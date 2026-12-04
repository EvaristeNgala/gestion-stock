import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Capacitor } from "@capacitor/core";
import ReceiptPrinter from "../../plugins/receiptPrinter";
import { signOut } from "firebase/auth";
import { auth } from "../../firebase";


import {
  collection,
  onSnapshot,
  query,
  where,
  addDoc,
  updateDoc,
  doc,
  getDoc,
  serverTimestamp,
  runTransaction,
  getDocsFromServer,
  getDocs,
} from "firebase/firestore";

import { db } from "../../firebase";
import styles from "./pos.module.css";

const POS_UNLOCK_REQUEST_KEY = "stockManagerPosUnlockRequest";

const readSavedPosTicket = () => {
  try {
    const session = JSON.parse(localStorage.getItem("storeSession") || "null");
    const activeCashier = JSON.parse(localStorage.getItem("stockManagerActiveCashier") || "null");
    const userId = session?.uid || session?.userId;

    if (
      !session?.storeId ||
      !userId ||
      activeCashier?.storeId !== session.storeId ||
      activeCashier?.userId !== userId ||
      !activeCashier?.cashSessionId
    ) return [];

    const key = `stockManagerPendingTicket:${session.storeId}:${userId}`;
    const saved = JSON.parse(localStorage.getItem(key) || "null");

    if (saved?.cashSessionId !== activeCashier.cashSessionId || !Array.isArray(saved.items)) {
      return [];
    }

    return saved.items;
  } catch (error) {
    console.error("Erreur récupération du ticket sauvegardé :", error);
    return [];
  }
};

function POS({ onLock }) {
  // ==============================
  // PRODUITS / TICKET
  // ==============================
  const navigate = useNavigate();

  // Identifiant stable de cette installation (web ou Android).
  // Il sert à retrouver l'appareil qui a effectué chaque vente.
  const [deviceId] = useState(() => {
    const storageKey = "stockManagerDeviceId";

    try {
      const savedDeviceId = localStorage.getItem(storageKey);
      if (savedDeviceId) return savedDeviceId;

      const generatedDeviceId =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `device-${Date.now()}-${Math.random().toString(36).slice(2)}`;

      localStorage.setItem(storageKey, generatedDeviceId);
      return generatedDeviceId;
    } catch (error) {
      console.error("Identifiant de l'appareil indisponible :", error);
      return `temporary-device-${Date.now()}`;
    }
  });

  const deviceType = Capacitor.getPlatform();

  const [showPosMenu, setShowPosMenu] = useState(false);
  const [showPrinterSettings, setShowPrinterSettings] = useState(false);
  const [printerDevices, setPrinterDevices] = useState([]);
  const [printerAddress, setPrinterAddress] = useState("");
  const [printerBusy, setPrinterBusy] = useState(false);
  const [printerNotice, setPrinterNotice] = useState("");
  const [autoPrint, setAutoPrint] = useState(false);
  const [leavingStore, setLeavingStore] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  // Verrouillage automatique après cinq minutes sans activité.
const POS_INACTIVITY_TIME = 5 * 60 * 1000;
  const [products, setProducts] = useState([]);
  const [ticket, setTicket] = useState(readSavedPosTicket);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState(
    "Tous les articles"
  );
  const [loading, setLoading] = useState(true);

  // Vente par mélange : les produits restent des lignes distinctes
  // afin de conserver le détail du stock et des rapports.
  const [showMixModal, setShowMixModal] = useState(false);
  const [mixFormat, setMixFormat] = useState("paquet");
  const [mixSearch, setMixSearch] = useState("");
  const [mixSelection, setMixSelection] = useState({});
  const [mixNotice, setMixNotice] = useState("");
  // Nombre de paquets que le mélange doit contenir (ex. 11 ou 6).
  const [mixTargetQuantity, setMixTargetQuantity] = useState(11);
  const [mixTargetDraft, setMixTargetDraft] = useState("11");
  const [mixQuantityDrafts, setMixQuantityDrafts] = useState({});

  // Produit actuellement sélectionné
  // pour la modal des variantes
  const [selectedProduct, setSelectedProduct] =
    useState(null);

  // Variante actuellement sélectionnée
  // pour choisir sa quantité
  const [selectedVariant, setSelectedVariant] =
    useState(null);

  // Quantité de la variante à ajouter
  const [variantQuantity, setVariantQuantity] =
    useState(1);

  // Affichage de la modal du ticket
  const [showTicket, setShowTicket] = useState(false);

  // ==============================
  // SESSION UTILISATEUR
  // ==============================

  const [session, setSession] = useState(null);
  // L'identité de caisse est toujours celle du compte connecté.
  const posChoosingUser = false;
  const [authorizedUsers, setAuthorizedUsers] = useState([]);
  const [selectedCashierId, setSelectedCashierId] = useState("");
  const [usersLoading, setUsersLoading] = useState(true);
  const [usersError, setUsersError] = useState("");

  // ==============================
  // CAISSE
  // ==============================

  const [cashSession, setCashSession] = useState(null);

  const [cashLoading, setCashLoading] =
    useState(true);

  const [openingCash, setOpeningCash] =
    useState(false);
  const [openingAmount, setOpeningAmount] = useState("");
  const [openingAmountError, setOpeningAmountError] = useState("");

  const [closingCash, setClosingCash] =
    useState(false);

  // Paiement en cours
  const [paying, setPaying] = useState(false);

  // Étapes du ticket : ticket -> paiement -> reçu
  const [ticketStep, setTicketStep] = useState("ticket");
  const [cashReceived, setCashReceived] = useState("");
  const [showCreditForm, setShowCreditForm] = useState(false);
  const [ticketCustomerName, setTicketCustomerName] = useState("");
  const [creditCustomerPhone, setCreditCustomerPhone] = useState("");
  const [lastSale, setLastSale] = useState(null);
  const [savingTicket, setSavingTicket] = useState(false);

  // ==============================
// ÉTAT DE LA CONNEXION
// ==============================

const [isOnline, setIsOnline] = useState(
  navigator.onLine
);

// ==============================
// VENTES EN ATTENTE DE SYNCHRO
// ==============================

const [pendingSalesCount, setPendingSalesCount] =
  useState(0);

const [syncingSales, setSyncingSales] = useState(false);
const syncBusyRef = useRef(false);
const [showSyncCenter, setShowSyncCenter] = useState(false);
const [syncProgress, setSyncProgress] = useState({ done: 0, total: 0 });
const [syncErrors, setSyncErrors] = useState({});
const [syncNotice, setSyncNotice] = useState("");
const getSyncErrorLabel = (error) => {
  const message = String(error?.message || "");
  if (message.includes("SYNC_STOCK_INSUFFICIENT")) return "Conflit de stock : intervention de l'administrateur requise";
  if (message.includes("SYNC_PRODUCT_NOT_FOUND")) return "Produit introuvable : intervention de l'administrateur requise";
  if (message.includes("SYNC_CASH_SESSION_NOT_FOUND")) return "Session de caisse introuvable";
  if (error?.code === "permission-denied") return "Accès Firebase refusé : vérifier les autorisations";
  if (error?.code === "unavailable" || error?.code === "deadline-exceeded") return "Connexion à Firebase indisponible";
  return "Échec de synchronisation : consulter les journaux ou réessayer";
};

useEffect(() => {
  const handleOnline = () => {
    console.log("🟢 Connexion Internet rétablie");
    // Afficher le suivi seulement au retour de connexion,
    // et uniquement si des ventes hors ligne attendent un envoi.
    try {
      const sales = JSON.parse(localStorage.getItem("stockManagerOfflineSales") || "[]");
      if (Array.isArray(sales) && sales.length > 0) {
        setShowSyncCenter(true);
      }
    } catch (error) {
      console.error("Lecture des ventes en attente impossible", error);
    }
    setIsOnline(true);
  };

  const handleOffline = () => {
    console.log("🟠 Connexion Internet perdue");
    setIsOnline(false);
  };

  window.addEventListener("online", handleOnline);
  window.addEventListener("offline", handleOffline);

  return () => {
    window.removeEventListener("online", handleOnline);
    window.removeEventListener("offline", handleOffline);
  };
}, []);


// ==============================
// VENTES HORS CONNEXION
// ==============================

const OFFLINE_SALES_KEY = "stockManagerOfflineSales";
// Historique durable sur cet appareil, distinct de la file de synchronisation.
const LOCAL_HISTORY_KEY = "stockManagerLocalSalesHistory";
const persistLocalSale = (sale) => {
  const existing = JSON.parse(localStorage.getItem(LOCAL_HISTORY_KEY) || "[]");
  const list = Array.isArray(existing) ? existing : [];
  const key = sale.offlineSaleId;
  const index = list.findIndex((item) => item.offlineSaleId === key);
  if (index >= 0) list[index] = { ...list[index], ...sale };
  else list.push(sale);
  localStorage.setItem(LOCAL_HISTORY_KEY, JSON.stringify(list));
  window.dispatchEvent(new Event("stockManagerSalesChanged"));
};


const getOfflineSales = () => {
  try {
    const saved =
      localStorage.getItem(OFFLINE_SALES_KEY);

    return saved ? JSON.parse(saved) : [];
  } catch (error) {
    console.error(
      "Erreur lecture ventes hors ligne :",
      error
    );

    return [];
  }
};

const saveOfflineSales = (sales) => {
  localStorage.setItem(
    OFFLINE_SALES_KEY,
    JSON.stringify(sales)
  );

  setPendingSalesCount(sales.length);
  window.dispatchEvent(new Event("stockManagerSalesChanged"));
};


// ==============================
// CHARGER LES VENTES EN ATTENTE
// ==============================

useEffect(() => {
  const offlineSales = getOfflineSales();

  setPendingSalesCount(offlineSales.length);
}, []);


  // ==============================
  // RÉCUPÉRER LA SESSION
  // ==============================

  useEffect(() => {
    try {
      const savedSession =
        localStorage.getItem("storeSession");

      if (savedSession) {
        const parsedSession =
          JSON.parse(savedSession);

        setSession(parsedSession);
      } else {
        console.warn(
          "Aucune session utilisateur trouvée."
        );

        setCashLoading(false);
      }
    } catch (error) {
      console.error(
        "Erreur récupération session :",
        error
      );

      setCashLoading(false);
    }
  }, []);

  // ==============================
  // INFORMATIONS SESSION
  // ==============================

  const storeId = session?.storeId || null;

  const connectedUserId = session?.uid || session?.userId || null;
  const connectedUserName = session?.userName || session?.name || session?.displayName || "Utilisateur";
  const connectedRole = session?.role || "cashier";
  const CASHIER_KEY = "stockManagerActiveCashier";
  const isAdminSession = connectedRole === "admin" && session?.loginMode === "admin";
  const printerKey = `stockManagerBluetoothPrinter:${storeId}`;
  const autoPrintKey = `stockManagerAutoPrint:${storeId}`;
  useEffect(() => {
    if (!storeId) return;
    setPrinterAddress(localStorage.getItem(printerKey) || "");
    setAutoPrint(localStorage.getItem(autoPrintKey) === "true");
  }, [storeId]);

  const openPrinterSettings = () => {
    setShowPosMenu(false);
    setPrinterNotice("");
    setShowPrinterSettings(true);
  };
  const searchPrinters = async () => {
    setPrinterBusy(true);
    setPrinterNotice("");
    try {
      if (!Capacitor.isNativePlatform()) throw new Error("Disponible dans l'APK Android uniquement.");
      const result = await ReceiptPrinter.getBluetoothPrinters();
      const devices = Array.isArray(result?.devices) ? result.devices : [];
      setPrinterDevices(devices);
      setPrinterNotice(devices.length ? `${devices.length} imprimante(s)/appareil(s) associé(s).` : "Aucun appareil Bluetooth associé trouvé.");
    } catch (error) {
      setPrinterNotice(error?.message || "Recherche Bluetooth impossible.");
    } finally { setPrinterBusy(false); }
  };
  const testPrinter = async () => {
    if (!printerAddress) return;
    setPrinterBusy(true);
    setPrinterNotice("");
    try {
      const result = await ReceiptPrinter.testBluetoothPrinter({ address: printerAddress });
      setPrinterNotice(result?.message || "Test envoyé. Vérifiez la sortie papier.");
    } catch (error) {
      setPrinterNotice(error?.message || "Échec de l'impression du ticket de test.");
    } finally { setPrinterBusy(false); }
  };

    // Déconnexion du magasin réservée à l'administrateur.
  // Les ventes hors connexion et l'historique local sont conservés.
  // Déconnexion admin : si sa caisse est ouverte, passer d'abord par la clôture.
  // Les ventes hors connexion et l'historique local ne sont jamais supprimés.
  const disconnectStore = async () => {
    if (!isAdminSession || logoutBusy) return;

    if (cashLoading) {
      alert("Patientez pendant la vérification de l'état de la caisse.");
      return;
    }

    if (ticket.length > 0 || showTicket) {
      alert("Terminez ou enregistrez le ticket en cours avant de vous déconnecter.");
      return;
    }

    const pendingCount = getOfflineSales().length;

    if (cashSession?.id) {
      if (syncBusyRef.current || pendingCount > 0) {
        setLeavingStore(false);
        setShowSyncCenter(true);
        alert("Synchronisez toutes les ventes hors connexion avant de clôturer la caisse et de vous déconnecter.");
        return;
      }

      if (!navigator.onLine) {
        alert("Une connexion Internet est nécessaire pour clôturer la caisse avant la déconnexion.");
        return;
      }

      try {
        localStorage.setItem("stockManagerLogoutAfterCashClosing", "true");
        setLeavingStore(false);
        setShowPosMenu(false);
        navigate("/cash-closing");
      } catch (error) {
        localStorage.removeItem("stockManagerLogoutAfterCashClosing");
        console.error("Impossible de préparer la déconnexion :", error);
        alert("Impossible de préparer la clôture. Réessayez.");
      }
      return;
    }

    const warning = pendingCount > 0
      ? `\\n\\nAttention : ${pendingCount} vente(s) hors connexion resteront conservées sur cet appareil et devront être synchronisées ultérieurement.`
      : "";
    const confirmed = window.confirm(
      `Voulez-vous vous déconnecter et revenir à la page de connexion ?${warning}`
    );
    if (!confirmed) return;

    setLogoutBusy(true);
    try {
      await signOut(auth);
      localStorage.removeItem("stockManagerDeviceStore");
      localStorage.removeItem("storeSession");
      localStorage.removeItem("stockManagerActiveCashier");
      localStorage.removeItem(POS_UNLOCK_REQUEST_KEY);
      localStorage.removeItem("stockManagerLogoutAfterCashClosing");
      // Ne pas supprimer stockManagerOfflineSales ni stockManagerLocalSalesHistory.
      setLeavingStore(false);
      navigate("/", { replace: true });
    } catch (error) {
      console.error("Erreur déconnexion magasin :", error);
      alert(error?.message || "Impossible de se déconnecter du magasin.");
    } finally {
      setLogoutBusy(false);
    }
  };

  // Identité POS : toujours celle de la session connectée.
  // Ne jamais réutiliser l'ancien caissier sauvegardé sur cet appareil.
  useEffect(() => {
    if (!storeId || !connectedUserId) {
      setAuthorizedUsers([]);
      setSelectedCashierId("");
      setUsersLoading(false);
      return;
    }
    setUsersLoading(true);
    const unsubscribe = onSnapshot(
      doc(db, "users", connectedUserId),
      (snapshot) => {
        const data = snapshot.exists() ? snapshot.data() : null;
        const isAdmin = connectedRole === "admin" && session?.loginMode === "admin";
        const allowed = isAdmin || (
          data?.storeId === storeId &&
          data?.status !== "inactive" &&
          data?.canAccessPOS !== false &&
          data?.permissions?.pos === true
        );
        setAuthorizedUsers(allowed ? [{
          id: connectedUserId,
          name: data?.name || connectedUserName,
          role: data?.role || connectedRole
        }] : []);
        setSelectedCashierId(allowed ? connectedUserId : "");
        setUsersError(allowed ? "" : "Ce compte n'est pas autorisé à utiliser la caisse.");
        setUsersLoading(false);
      },
      (error) => {
        console.error("Vérification de l'utilisateur POS :", error);
        setAuthorizedUsers([]);
        setSelectedCashierId("");
        setUsersError("Impossible de vérifier les droits de ce compte.");
        setUsersLoading(false);
      }
    );
    return () => unsubscribe();
  }, [storeId, connectedUserId, connectedRole, connectedUserName, session?.loginMode]);

  const selectedCashier = authorizedUsers.find((u) => u.id === connectedUserId);
  const userId = selectedCashier?.id || null;
  const userName = selectedCashier?.name || connectedUserName;
  const userRole = selectedCashier?.role || connectedRole;
  const pendingTicketStorageKey =
    storeId && userId ? `stockManagerPendingTicket:${storeId}:${userId}` : null;
  const ticketRef = useRef(ticket);

  useEffect(() => {
    ticketRef.current = ticket;
  }, [ticket]);

  // Garder le caissier actif pour les pages de clôture et d'historique.
  useEffect(() => {
    if (!cashSession?.id || !storeId || !userId) return;
    localStorage.setItem(CASHIER_KEY, JSON.stringify({
      storeId, userId, userName, role: userRole, cashSessionId: cashSession.id,
    }));
  }, [cashSession?.id, storeId, userId, userName, userRole]);

  // Sauvegarder le ticket pour le retrouver après le passage par la page PIN.
  useEffect(() => {
    if (!cashSession?.id || !pendingTicketStorageKey) return;

    try {
      localStorage.setItem(
        pendingTicketStorageKey,
        JSON.stringify({ cashSessionId: cashSession.id, items: ticket })
      );
    } catch (error) {
      console.error("Sauvegarde du ticket impossible :", error);
    }
  }, [ticket, cashSession?.id, pendingTicketStorageKey]);

  // ==============================
// VERROUILLER LE POS
// ==============================

// Enregistre une demande de verrouillage et sauvegarde le ticket en cours.
// Cette même demande sera utilisée par la page PIN au prochain accès au POS.
const savePosUnlockRequest = () => {
  if (!cashSession?.id || !cashSession?.userId || !storeId) {
    return false;
  }

  try {
    if (pendingTicketStorageKey) {
      localStorage.setItem(
        pendingTicketStorageKey,
        JSON.stringify({
          cashSessionId: cashSession.id,
          items: ticketRef.current
        })
      );
    }

    localStorage.setItem(
      POS_UNLOCK_REQUEST_KEY,
      JSON.stringify({
        storeId,
        userId: cashSession.userId,
        cashSessionId: cashSession.id,
        role: cashSession.role || userRole,
        requestedAt: Date.now()
      })
    );

    return true;
  } catch (error) {
    console.error("Erreur sauvegarde verrouillage POS :", error);
    return false;
  }
};

// Quitter le POS : la page demandée s'ouvre normalement, mais le prochain
// retour au POS exigera le PIN du caissier.
const leavingPosRef = useRef(false);

const navigateAwayFromPOS = (path) => {
  // Le verrouillage par PIN au changement de page est réservé à l'APK.
  if (Capacitor.isNativePlatform() && cashSession?.id) {
    const saved = savePosUnlockRequest();
    if (!saved) {
      alert("Impossible de sécuriser le POS. Réessayez.");
      return;
    }
    leavingPosRef.current = true;
    onLock?.();
  }

  setShowPosMenu(false);
  navigate(path);
};

const lockPOS = () => {
  // Sur le Web, le POS reste accessible sans verrouillage PIN.
  if (!Capacitor.isNativePlatform()) return;

  if (!cashSession?.id || !cashSession?.userId || !storeId) {
    alert("Aucune caisse ouverte à verrouiller.");
    return;
  }

  if (!savePosUnlockRequest()) {
    alert("Impossible de verrouiller le POS.");
    return;
  }

  leavingPosRef.current = true;
  setShowPosMenu(false);
  onLock?.();
  navigate("/pin", { replace: true });
};

// Au retour sur le POS, une demande de verrouillage laissée sur cet appareil
// force l'affichage de la page PIN avant de reprendre les ventes.
const checkingReturnLockRef = useRef(false);

useEffect(() => {
  // Les demandes de déverrouillage PIN ne concernent que l'APK.
  // On efface aussi une éventuelle ancienne demande créée sur le Web.
  if (!Capacitor.isNativePlatform()) {
    localStorage.removeItem(POS_UNLOCK_REQUEST_KEY);
    return;
  }

  if (
    !cashSession?.id ||
    !storeId ||
    !userId ||
    cashLoading ||
    leavingPosRef.current ||
    checkingReturnLockRef.current
  ) return;

  try {
    const request = JSON.parse(
      localStorage.getItem(POS_UNLOCK_REQUEST_KEY) || "null"
    );

    const mustUnlock =
      request?.storeId === storeId &&
      request?.userId === userId &&
      request?.cashSessionId === cashSession.id;

    if (mustUnlock) {
      checkingReturnLockRef.current = true;
      onLock?.();
      navigate("/pin", { replace: true });
    }
  } catch (error) {
    console.error("Vérification du verrouillage au retour impossible :", error);
  }
}, [cashSession?.id, storeId, userId, cashLoading, navigate, onLock]);

// Si l'utilisateur quitte l'application ou passe sur une autre application,
// on sauvegarde le verrouillage. Au retour, il devra saisir son PIN.
useEffect(() => {
  // Le verrouillage en arrière-plan est réservé à l'APK.
  // F5 sur le Web ne déclenchera donc plus de demande de PIN.
  if (!Capacitor.isNativePlatform() || !cashSession?.id) return;

  const handlePageHide = () => {
    savePosUnlockRequest();
  };

  const handleVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      savePosUnlockRequest();
      return;
    }

    if (document.visibilityState === "visible") {
      try {
        const request = JSON.parse(
          localStorage.getItem(POS_UNLOCK_REQUEST_KEY) || "null"
        );

        if (
          request?.storeId === storeId &&
          request?.userId === userId &&
          request?.cashSessionId === cashSession.id
        ) {
          checkingReturnLockRef.current = true;
          onLock?.();
          navigate("/pin", { replace: true });
        }
      } catch (error) {
        console.error("Vérification du retour dans l'application impossible :", error);
      }
    }
  };

  window.addEventListener("pagehide", handlePageHide);
  document.addEventListener("visibilitychange", handleVisibilityChange);

  return () => {
    window.removeEventListener("pagehide", handlePageHide);
    document.removeEventListener("visibilitychange", handleVisibilityChange);
  };
}, [cashSession?.id, cashSession?.userId, storeId, userId, navigate, onLock]);

// ==============================
// VERROUILLAGE AUTOMATIQUE
// ==============================

useEffect(() => {
  // Le verrouillage après 5 minutes d'inactivité est réservé à l'APK.
  if (!Capacitor.isNativePlatform() || !cashSession?.id) return;

  let inactivityTimer = null;

  const startTimer = () => {
    if (inactivityTimer) clearTimeout(inactivityTimer);
    inactivityTimer = setTimeout(() => {
      lockPOS();
    }, POS_INACTIVITY_TIME);
  };

  const handleActivity = () => startTimer();
  const events = ["mousedown", "touchstart", "keydown", "click"];

  events.forEach(eventName => window.addEventListener(eventName, handleActivity));
  startTimer();

  return () => {
    if (inactivityTimer) clearTimeout(inactivityTimer);
    events.forEach(eventName => window.removeEventListener(eventName, handleActivity));
  };
  // Le timer dépend de l'identité de la caisse, pas du contenu du ticket.
  // eslint-disable-next-line react-hooks/exhaustive-deps
}, [cashSession?.id, cashSession?.userId, storeId]);

  // ==============================
  // VÉRIFIER LA CAISSE
  // ==============================

  useEffect(() => {
    if (!storeId || !userId) {
      setCashSession(null);
      if (session) {
        setCashLoading(false);
      }

      return;
    }

    setCashLoading(true);

    const cashSessionsRef = collection(
      db,
      "cashSessions"
    );

    const cashQuery = query(
      cashSessionsRef,
      where("storeId", "==", storeId),
      where("userId", "==", userId),
      where("status", "==", "open")
    );

    const unsubscribe = onSnapshot(
      cashQuery,
      (snapshot) => {
        if (!snapshot.empty) {
          const cashDoc =
            snapshot.docs[0];

          setCashSession({
            id: cashDoc.id,
            ...cashDoc.data(),
          });
        } else {
          setCashSession(null);
        }

        setCashLoading(false);
      },
      (error) => {
        console.error(
          "Erreur vérification caisse :",
          error
        );

        setCashSession(null);
        setCashLoading(false);
      }
    );

    return () => unsubscribe();
  }, [storeId, userId, session]);

  // ==============================
  // OUVRIR LA CAISSE
  // ==============================

  const openCashRegister = async () => {
    if (!storeId || !userId || !selectedCashier) {
      return;
    }

    if (cashSession) {
      return;
    }

    // Le fonds initial peut être égal à zéro, mais doit être renseigné.
    const enteredAmount = openingAmount.trim().replace(",", ".");
    const amount = Number(enteredAmount);

    if (enteredAmount === "" || !Number.isFinite(amount) || amount < 0) {
      setOpeningAmountError("Indiquez un montant valide (0 autorisé).");
      return;
    }

    if (!navigator.onLine) {
      setOpeningAmountError("Connexion Internet nécessaire pour ouvrir la caisse.");
      return;
    }

    setOpeningAmountError("");
    setOpeningCash(true);

    try {
      // Vérification serveur pour éviter deux caisses ouvertes pour le même employé.
      const alreadyOpen = await getDocsFromServer(query(
        collection(db, "cashSessions"),
        where("storeId", "==", storeId),
        where("userId", "==", userId),
        where("status", "==", "open")
      ));

      if (!alreadyOpen.empty) {
        throw new Error("Cet utilisateur a déjà une caisse ouverte.");
      }

      const newCashSession = {
        storeId,
        userId,
        userName,
        role: userRole,
        openedAt: serverTimestamp(),
        closedAt: null,
        status: "open",
        openingAmount: amount,
        openingCurrency: "FC",
        totalSales: 0,
        numberOfSales: 0,
        createdAt: serverTimestamp(),
      };

      const documentReference = await addDoc(
        collection(db, "cashSessions"),
        newCashSession
      );

      setCashSession({
        id: documentReference.id,
        ...newCashSession,
        openedAt: new Date(),
      });

      setOpeningAmount("");
      setOpeningAmountError("");
    } catch (error) {
      console.error("Erreur ouverture caisse :", error);
      setOpeningAmountError(
        error.message || "Impossible d'ouvrir la caisse."
      );
    } finally {
      setOpeningCash(false);
    }
  };

  // ==============================
  // FERMER LA CAISSE
  // ==============================

  const closeCashRegister = async () => {
    if (!cashSession?.id) {
      return;
    }

    if (ticket.length > 0) {
      setShowTicket(true);

      return;
    }

    if (syncBusyRef.current || getOfflineSales().length > 0) {
      setShowSyncCenter(true);
       return;
    }
    if (!navigator.onLine) {
       return;
    }
    const confirmation = window.confirm(
      "Voulez-vous vraiment fermer la caisse ?"
    );

    if (!confirmation) {
      return;
    }

    try {
      setClosingCash(true);

      const cashSessionRef = doc(
        db,
        "cashSessions",
        cashSession.id
      );

      await updateDoc(
        cashSessionRef,
        {
          closedAt: serverTimestamp(),
          status: "closed",
        }
      );

      if (pendingTicketStorageKey) {
        localStorage.removeItem(pendingTicketStorageKey);
      }
      localStorage.removeItem(POS_UNLOCK_REQUEST_KEY);
      setCashSession(null);
      setTicket([]);
    } catch (error) {
      console.error(
        "Erreur fermeture caisse :",
        error
      );
    } finally {
      setClosingCash(false);
    }
  };

  // ==============================
  // FORMAT HEURE
  // ==============================

  const formatTime = (timestamp) => {
    if (!timestamp) {
      return "--:--";
    }

    let date;

    if (
      typeof timestamp.toDate ===
      "function"
    ) {
      date = timestamp.toDate();
    } else if (
      timestamp instanceof Date
    ) {
      date = timestamp;
    } else {
      date = new Date(timestamp);
    }

    if (Number.isNaN(date.getTime())) {
      return "--:--";
    }

    return date.toLocaleTimeString(
      "fr-FR",
      {
        hour: "2-digit",
        minute: "2-digit",
      }
    );
  };

  // ==============================
  // RÉCUPÉRATION DES PRODUITS
  // ==============================

  useEffect(() => {
  // Attendre que la session utilisateur soit disponible
  if (!storeId) {
    setProducts([]);
    setLoading(false);
    return;
  }

  setLoading(true);

  // Charger uniquement les produits
  // appartenant au magasin connecté
  const productsQuery = query(
    collection(db, "products"),
    where("storeId", "==", storeId)
  );

  const unsubscribe = onSnapshot(
    productsQuery,

    // ==============================
    // DONNÉES REÇUES
    // ==============================
    (snapshot) => {
      const productsData = snapshot.docs.map(
        (productDoc) => ({
          id: productDoc.id,
          ...productDoc.data(),
        })
      );

      setProducts(productsData);
      setLoading(false);

      // Permet de savoir si les données
      // proviennent du cache local
      if (snapshot.metadata.fromCache) {
        console.log(
          "📦 Produits chargés depuis le cache local"
        );
      } else {
        console.log(
          "☁️ Produits chargés depuis Firebase"
        );
      }
    },

    // ==============================
    // ERREUR
    // ==============================
    (error) => {
      console.error(
        "Erreur chargement produits :",
        error
      );

      setLoading(false);
    }
  );

  return () => unsubscribe();
}, [storeId]);

  // ==============================
  // CATÉGORIES
  // ==============================

  const categories = [
    "Tous les articles",

    ...new Set(
      products
        .filter(
          (product) =>
            product.isActive !== false
        )
        .map(
          (product) =>
            product.categoryName ||
            product.category
        )
        .filter(Boolean)
    ),
  ];

  // ==============================
  // FILTRAGE
  // ==============================

  const filteredProducts =
    products.filter((product) => {
      const isActive =
        product.isActive !== false;

      if (!isActive) {
        return false;
      }

      const name =
        product.productName || "";

      const matchSearch = name
        .toLowerCase()
        .includes(
          search.toLowerCase()
        );

      const productCategory =
        product.categoryName ||
        product.category ||
        "";

      const matchCategory =
        category ===
          "Tous les articles" ||
        productCategory === category;

      return (
        matchSearch &&
        matchCategory
      );
    });

  // ==============================

  // ==============================
  // RÉCUPÉRER LES VARIANTES VALIDES
  // ==============================

  const getValidVariants = (
    product
  ) => {
    if (
      !Array.isArray(
        product?.variants
      )
    ) {
      return [];
    }

    return product.variants.filter(
      (variant) =>
        variant &&
        variant.type?.trim() !==
          "" &&
        Number(
          variant.quantity || 0
        ) > 0
    );
  };

  // ==============================
  // VENTE PAR MÉLANGE
  // ==============================

  // Lit le nombre de paquets indiqué dans le nom de la variante.
  // Exemple : "10+1 paquets" devient 11 ; "6 paquets" devient 6.
  // La quantité réelle de stock reste celle de variant.quantity (bouteilles).
  const getPackageCountFromVariant = (variant) => {
    const type = String(variant?.type || "").toLowerCase()
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const match = type.match(/(\d+(?:\s*\+\s*\d+)*)\s*(?:paquet|pack)/i)
      || type.match(/(?:paquet|pack)\s*(?:de\s*)?(\d+(?:\s*\+\s*\d+)*)/i)
      || type.match(/^\s*(\d+(?:\s*\+\s*\d+)*)/);
    if (!match) return 0;
    return match[1].split("+").reduce((sum, part) => sum + Number(part.trim()), 0);
  };

  // Pour le mélange, une variante représente une offre complète (ex. 11 paquets
  // pour 50 000 FC et 132 bouteilles). Chaque quantité choisie dans le mélange
  // représente UN paquet : on divise donc la conversion et le prix par le
  // nombre de paquets de l'offre.
  const getMixSaleOption = (product, format, targetPackageCount = mixTargetQuantity) => {
    const variants = getValidVariants(product);
    if (format === "paquet") {
      const target = Math.max(1, Math.floor(Number(targetPackageCount) || 0));
      return variants.find((variant) => {
        const packageCount = getPackageCountFromVariant(variant);
        const stockConversion = Number(variant.quantity || 0);
        return packageCount === target
          && stockConversion > 0
          && Number.isInteger(stockConversion / packageCount)
          && Number(variant.price || 0) > 0;
      }) || null;
    }

    const normalize = (value) => String(value || "").toLowerCase()
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const variant = variants.find((item) => {
      const type = normalize(item.type);
      return type.includes("bouteille") || type.includes("bottle") || type === "unite" || type === "unit";
    });
    if (variant) return variant;
    if (variants.length === 0) {
      return { type: product.stockUnit || "Bouteille", quantity: 1, price: product.price ?? product.sellingPrice ?? 0 };
    }
    return null;
  };

  const openMixModal = () => {
    if (!cashSession) {
      alert("Ouvrez d'abord la caisse pour effectuer une vente.");
      return;
    }
    setMixFormat("paquet");
    setMixSearch("");
    setMixSelection({});
    setMixNotice("");
    setMixTargetQuantity(11);
    setMixTargetDraft("11");
    setMixQuantityDrafts({});
    setShowMixModal(true);
  };

  const changeMixFormat = (format) => {
    setMixFormat(format);
    setMixSelection({});
    setMixNotice("");
  };

  const getMixReferencePrice = (selection = mixSelection) => {
    const firstEntry = Object.entries(selection)[0];
    if (!firstEntry) return null;
    const product = products.find((item) => item.id === firstEntry[0]);
    const option = product && getMixSaleOption(product, mixFormat, mixTargetQuantity);
    return option ? Number(option.price || 0) : null;
  };

  const toggleMixProduct = (product) => {
    const option = getMixSaleOption(product, mixFormat, mixTargetQuantity);
    if (!option) {
      setMixNotice(`${product.productName} ne possède pas une variante de ${mixTargetQuantity} paquets avec une conversion valide.`);
      return;
    }

    const offerPrice = Number(option.price || 0);
    const packageCount = getPackageCountFromVariant(option);
    const packageStockConversion = Number(option.quantity || 0) / packageCount;
    if (!Number.isFinite(offerPrice) || offerPrice <= 0 || packageStockConversion <= 0) {
      setMixNotice(`Le prix ou la conversion de ${product.productName} est invalide.`);
      return;
    }

    if (mixSelection[product.id]) {
      setMixSelection((current) => {
        const next = { ...current };
        delete next[product.id];
        return next;
      });
      setMixQuantityDrafts((current) => {
        const next = { ...current };
        delete next[product.id];
        return next;
      });
      setMixNotice("");
      return;
    }

    const referencePrice = getMixReferencePrice();
    if (referencePrice !== null && Math.abs(offerPrice - referencePrice) > 0.000001) {
      setMixNotice(`Ajout refusé : ${product.productName} est à ${offerPrice.toLocaleString("fr-FR")} FC pour l'offre, alors que les produits déjà sélectionnés sont à ${referencePrice.toLocaleString("fr-FR")} FC.`);
      return;
    }

    setMixSelection((current) => ({ ...current, [product.id]: 1 }));
    setMixQuantityDrafts((current) => ({ ...current, [product.id]: "1" }));
    setMixNotice("");
  };

  const updateMixQuantity = (productId, value) => {
    const product = products.find((item) => item.id === productId);
    const option = product && getMixSaleOption(product, mixFormat, mixTargetQuantity);
    if (!product || !option) return;
    const packageCount = getPackageCountFromVariant(option);
    const packageStockConversion = Number(option.quantity || 0) / packageCount;
    const maxQuantity = Math.floor(Number(product.stock || 0) / packageStockConversion);
    const quantity = Math.min(maxQuantity, Math.max(1, Math.floor(Number(value) || 1)));
    setMixSelection((current) => ({ ...current, [productId]: quantity }));
  };

  const confirmMixSale = () => {
    const selected = Object.entries(mixSelection);
    if (selected.length < 2) {
      setMixNotice("Sélectionnez au moins deux produits pour créer un mélange.");
      return;
    }

    const targetPackageCount = Math.max(1, Math.floor(Number(mixTargetQuantity) || 0));
    const selectedPackageCount = selected.reduce((sum, [, quantity]) => sum + Number(quantity || 0), 0);
    if (selectedPackageCount !== targetPackageCount) {
      setMixNotice(`Le mélange doit contenir exactement ${targetPackageCount} paquets. Vous en avez sélectionné ${selectedPackageCount}.`);
      return;
    }

    let preparedItems = [];
    let referenceOfferPrice = null;
    const mixGroupId = `mix-${Date.now()}`;

    for (const [productId, rawQuantity] of selected) {
      const quantity = Math.floor(Number(rawQuantity) || 0);
      const product = products.find((item) => item.id === productId);
      const option = product && getMixSaleOption(product, "paquet", targetPackageCount);
      if (!product || !option || quantity <= 0) {
        setMixNotice("Un des produits sélectionnés ne possède plus la variante demandée.");
        return;
      }

      const offerPrice = Number(option.price || 0);
      if (referenceOfferPrice === null) referenceOfferPrice = offerPrice;
      if (Math.abs(offerPrice - referenceOfferPrice) > 0.000001) {
        setMixNotice("Vente refusée : tous les produits du mélange doivent avoir exactement le même prix d'offre.");
        return;
      }

      const packageCount = getPackageCountFromVariant(option);
      const fullOfferStockConversion = Number(option.quantity || 0);
      const packageStockConversion = fullOfferStockConversion / packageCount;
      if (!Number.isInteger(packageStockConversion) || packageStockConversion <= 0) {
        setMixNotice(`La conversion de ${product.productName} est invalide : impossible de convertir l'offre en paquets individuels.`);
        return;
      }

      const alreadyInTicket = ticket
        .filter((item) => item.productId === productId)
        .reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.variantQuantity || 1), 0);
      const requiredStock = alreadyInTicket + quantity * packageStockConversion;
      if (requiredStock > Number(product.stock || 0)) {
        setMixNotice(`Stock insuffisant pour ${product.productName}. Disponible : ${Math.floor(Math.max(0, Number(product.stock || 0) - alreadyInTicket) / packageStockConversion)} paquet(s).`);
        return;
      }

      const basePurchasePrice = Number(product.purchasePrice || 0);
      preparedItems.push({
        productId: product.id,
        name: product.productName || "Produit",
        price: referenceOfferPrice / targetPackageCount,
        quantity,
        variantType: `Paquet (mélange ${targetPackageCount})`,
        variantQuantity: packageStockConversion,
        stockUnit: product.stockUnit || "",
        stockAvailable: Number(product.stock || 0),
        categoryName: product.categoryName || product.category || "Non classé",
        basePurchasePrice,
        purchasePrice: basePurchasePrice * packageStockConversion,
        mixGroupId,
        mixFormat: "paquet",
        mixPricingModel: "per-package",
        mixOfferPrice: referenceOfferPrice,
        mixPackageCount: targetPackageCount,
        mixOfferVariantType: option.type,
      });
    }

    setTicket((current) => [...current, ...preparedItems]);
    setShowMixModal(false);
    setMixSelection({});
    setMixSearch("");
    setMixNotice("");
  };

  // Nombres de paquets réellement proposés par les variantes du magasin.
  // Ils alimentent les suggestions du champ de recherche numérique.
  const mixTargetSuggestions = [...new Set(
    products.flatMap((product) =>
      getValidVariants(product)
        .filter((variant) => {
          const packageCount = getPackageCountFromVariant(variant);
          const stockConversion = Number(variant.quantity || 0);
          return packageCount >= 2
            && stockConversion > 0
            && Number.isInteger(stockConversion / packageCount)
            && Number(variant.price || 0) > 0;
        })
        .map((variant) => getPackageCountFromVariant(variant))
    )
  )].sort((a, b) => a - b);

  const mixProducts = products.filter((product) => {
    if (product.isActive === false) return false;
    const name = String(product.productName || "").toLowerCase();
    if (!name.includes(mixSearch.toLowerCase())) return false;
    return Boolean(getMixSaleOption(product, "paquet", mixTargetQuantity));
  });

  // ==============================
  // CLIQUER SUR UN PRODUIT
  // ==============================

  const handleProductClick = (
    product
  ) => {
    if (!cashSession) {
      return;
    }

    if (product.isActive === false) {
      return;
    }

    const variants =
      getValidVariants(product);

    if (variants.length > 0) {
      setSelectedProduct(product);
      setSelectedVariant(null);
      setVariantQuantity(1);

      return;
    }

    addToTicket(product, null, 1);
  };

  // ==============================
  // AJOUT AU TICKET
  // ==============================

  const addToTicket = (
    product,
    variant = null,
    quantityToAdd = 1
  ) => {
    if (!cashSession) {
      return false;
    }

    if (product.isActive === false) {
      return false;
    }

    const stock = Number(
      product.stock || 0
    );

    const variantQuantity = Number(
      variant?.quantity || 1
    );

    const price = Number(
      variant?.price ??
        product.price ??
        product.sellingPrice ??
        0
    );

    const variantType =
      variant?.type?.trim() ||
      product.stockUnit ||
      "Unité";

    const quantity = Number(
      quantityToAdd || 0
    );

    // ==============================
    // VÉRIFICATIONS
    // ==============================

    if (quantity <= 0) {
      return false;
    }

    if (stock <= 0) {
      return false;
    }

    if (variantQuantity <= 0) {
      return false;
    }

    // Stock nécessaire pour la quantité demandée
    const requiredStock =
      quantity * variantQuantity;

    if (requiredStock > stock) {

      return false;
    }

    // ==============================
    // ARTICLE EXISTANT
    // ==============================

    const existingIndex =
      ticket.findIndex(
        (item) =>
          item.productId ===
            product.id &&
          item.variantType ===
            variantType
      );

    if (existingIndex !== -1) {
      const existingItem =
        ticket[existingIndex];

      const newQuantity =
        existingItem.quantity +
        quantity;

      const newRequiredStock =
        newQuantity *
        existingItem.variantQuantity;

      if (
        newRequiredStock >
        stock
      ) {
        return false;
      }

      setTicket(
        ticket.map(
          (item, index) =>
            index === existingIndex
              ? {
                  ...item,
                  quantity:
                    newQuantity,
                  stockAvailable:
                    stock,
                }
              : item
        )
      );

      return true;
    }

    // ==============================
    // NOUVEL ARTICLE
    // ==============================

    setTicket([
      ...ticket,
      {
        productId:
          product.id,

        name:
          product.productName ||
          "Produit",

        price,

        quantity,

        variantType,

        variantQuantity,

        stockUnit:
          product.stockUnit || "",

        stockAvailable:
          stock,

        categoryName:
          product.categoryName ||
          product.category ||
          "Non classé",

        // Prix d'achat de l'unité de stock de base.
        basePurchasePrice: Number(
          product.purchasePrice || 0
        ),

        // Coût d'achat réel d'une variante vendue.
        // Exemple : pack de 12 bouteilles => prix achat bouteille × 12.
        purchasePrice:
          Number(product.purchasePrice || 0) *
          variantQuantity,
      },
    ]);

    return true;
  };

  // ==============================
  // CHOISIR UNE VARIANTE
  // ==============================

  const handleVariantClick = (
    product,
    variant
  ) => {
    const stock = Number(
      product.stock || 0
    );

    const conversionQuantity =
      Number(
        variant.quantity || 0
      );

    if (
      conversionQuantity <= 0
    ) {
      return;
    }

    if (
      stock <
      conversionQuantity
    ) {
      return;
    }

    // On ne ferme plus la modal.
    // On ouvre maintenant la sélection
    // de quantité.
    setSelectedVariant(variant);
    setVariantQuantity(1);
  };

  // ==============================
  // AUGMENTER QUANTITÉ VARIANTE
  // ==============================

  const increaseVariantQuantity = () => {
    if (
      !selectedProduct ||
      !selectedVariant
    ) {
      return;
    }

    const stock = Number(
      selectedProduct.stock || 0
    );

    const conversionQuantity =
      Number(
        selectedVariant.quantity || 1
      );

    const maxQuantity = Math.floor(
      stock / conversionQuantity
    );

    if (
      variantQuantity >=
      maxQuantity
    ) {
      return;
    }

    setVariantQuantity(
      (current) => current + 1
    );
  };

  // ==============================
  // DIMINUER QUANTITÉ VARIANTE
  // ==============================

  const decreaseVariantQuantity = () => {
    setVariantQuantity(
      (current) =>
        current > 1
          ? current - 1
          : 1
    );
  };

  // ==============================
  // CONFIRMER VARIANTE
  // ==============================

  const confirmVariant = () => {
    if (
      !selectedProduct ||
      !selectedVariant
    ) {
      return;
    }

    const added =
      addToTicket(
        selectedProduct,
        selectedVariant,
        variantQuantity
      );

    if (added) {
      setSelectedProduct(null);
      setSelectedVariant(null);
      setVariantQuantity(1);
    }
  };

  // ==============================
  // FERMER MODAL VARIANTE
  // ==============================

  const closeVariantModal = () => {
    setSelectedProduct(null);
    setSelectedVariant(null);
    setVariantQuantity(1);
  };

  // ==============================
  // AUGMENTER QUANTITÉ TICKET
  // ==============================

  const increaseQuantity = (
    index
  ) => {
    const item = ticket[index];

    const stock = Number(
      item.stockAvailable || 0
    );

    const newQuantity =
      item.quantity + 1;

    const requiredStock =
      newQuantity *
      item.variantQuantity;

    if (
      requiredStock >
      stock
    ) {
      return;
    }

    setTicket(
      ticket.map(
        (
          ticketItem,
          itemIndex
        ) =>
          itemIndex === index
            ? {
                ...ticketItem,
                quantity:
                  newQuantity,
              }
            : ticketItem
      )
    );
  };

  // ==============================
  // DIMINUER QUANTITÉ
  // ==============================

  const decreaseQuantity = (
    index
  ) => {
    const item = ticket[index];

    if (item.quantity <= 1) {
      removeFromTicket(index);

      return;
    }

    setTicket(
      ticket.map(
        (
          ticketItem,
          itemIndex
        ) =>
          itemIndex === index
            ? {
                ...ticketItem,
                quantity:
                  ticketItem.quantity -
                  1,
              }
            : ticketItem
      )
    );
  };

  // ==============================
  // SUPPRIMER DU TICKET
  // ==============================

  const removeFromTicket = (
    index
  ) => {
    setTicket(
      ticket.filter(
        (_, itemIndex) =>
          itemIndex !== index
      )
    );
  };

  // ==============================
  // VIDER LE TICKET
  // ==============================

  const clearTicket = () => {
    if (ticket.length === 0) {
      return;
    }

    const confirmation =
      window.confirm(
        "Voulez-vous vraiment vider le ticket ?"
      );

    if (confirmation) {
      setTicket([]);
    }
  };

  // ==============================
  // TOTAL
  // ==============================

  const total = Math.round(ticket.reduce(
    (sum, item) =>
      sum +
      Number(item.price || 0) *
        Number(item.quantity || 0),
    0
  ) * 100) / 100;

  // ==============================
  // NOMBRE ARTICLES
  // ==============================

  const totalItems =
    ticket.reduce(
      (sum, item) =>
        sum + item.quantity,
      0
    );

  // ==============================
  // QUANTITÉ STOCK DE BASE
  // ==============================

  const getBaseQuantity = (
    item
  ) => {
    return (
      item.quantity *
      item.variantQuantity
    );
  };

  // ==============================
  // PARCOURS TICKET / PAIEMENT
  // ==============================

  const openTicket = () => {
    setTicketStep("ticket");
    setCashReceived("");
    setShowCreditForm(false);
    setTicketCustomerName("");
    setCreditCustomerPhone("");
    setLastSale(null);
    setShowTicket(true);
  };

  const openPayment = () => {
    if (ticket.length === 0) {
      return;
    }

    setCashReceived(String(total));
    setTicketStep("payment");
  };

  // Enregistre seulement le ticket pour le reprendre plus tard.
  // Aucun stock n'est retiré et la vente n'entre pas dans le rapport.
  const savePendingTicket = async () => {
    if (savingTicket || ticket.length === 0) return;

    if (!cashSession?.id || !storeId || !userId) {
      return;
    }

    try {
      setSavingTicket(true);

      await addDoc(collection(db, "savedTickets"), {
        storeId,
        cashSessionId: cashSession.id,
        userId,
        userName,
        userRole,
        items: ticket,
        total,
        totalItems,
        status: "pending",
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      setTicket([]);
      setShowTicket(false);
      setTicketStep("ticket");
      setCashReceived("");

    } catch (error) {
      console.error("Erreur enregistrement ticket :", error);
    } finally {
      setSavingTicket(false);
    }
  };

  // ==============================
// VALIDER UNE VENTE HORS CONNEXION
// ==============================

const handleOfflinePayment = async (received, creditCustomer = null) => {
if (!cashSession?.id) {
    return false;
  }

  if (!storeId || !userId) {
    return false;
  }

  if (ticket.length === 0) {
    return false;
  }

  // Un mélange doit toujours conserver exactement le nombre de paquets
  // demandé, même si le vendeur modifie ensuite les quantités sur le ticket.
  const mixGroupsOnTicket = new Map();
  ticket.forEach((item) => {
    if (item.mixPricingModel !== "per-package" || !item.mixGroupId) return;
    if (!mixGroupsOnTicket.has(item.mixGroupId)) mixGroupsOnTicket.set(item.mixGroupId, []);
    mixGroupsOnTicket.get(item.mixGroupId).push(item);
  });
  for (const items of mixGroupsOnTicket.values()) {
    const expectedCount = Number(items[0]?.mixPackageCount || 0);
    const actualCount = items.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
    if (expectedCount <= 0 || actualCount !== expectedCount) {
      alert(`Mélange incomplet ou modifié : il faut exactement ${expectedCount} paquets. Quantité actuelle : ${actualCount}. Corrigez le ticket avant de payer.`);
      return false;
    }
    const expectedOfferPrice = Number(items[0]?.mixOfferPrice || 0);
    const actualOfferPrice = items.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.quantity || 0), 0);
    if (Math.abs(actualOfferPrice - expectedOfferPrice) > 0.02) {
      alert("Le prix du mélange ne correspond plus au prix de l'offre. Retirez le mélange et recréez-le.");
      return false;
    }
  }

  if (!Number.isFinite(received) || received < 0 || (!creditCustomer && received < total)) {
    return false;
  }

  const saleCustomerName = String(ticketCustomerName || "").trim();

  if (creditCustomer && !saleCustomerName) {
    alert("Le nom du client est obligatoire pour une vente non encaissée.");
    return false;
  }

  try {
    setPaying(true);

    // ==============================
    // QUANTITÉ À RETIRER PAR PRODUIT
    // ==============================

    const stockByProduct = {};

    ticket.forEach((item) => {
      const baseQuantity =
        Number(item.quantity || 0) *
        Number(item.variantQuantity || 1);

      if (!stockByProduct[item.productId]) {
        stockByProduct[item.productId] = 0;
      }

      stockByProduct[item.productId] += baseQuantity;
    });

    // ==============================
    // VÉRIFIER LE STOCK LOCAL
    // ==============================

    for (const [productId, quantityToRemove] of Object.entries(
      stockByProduct
    )) {
      const product = products.find(
        (currentProduct) =>
          currentProduct.id === productId
      );

      if (!product) {
        return false;
      }

      const currentStock =
        Number(product.stock || 0);

      if (currentStock < quantityToRemove) {
        return false;
      }
    }

    // ==============================
    // CONSTRUIRE LES ARTICLES
    // ==============================

    const saleItems = ticket.map((item) => {
      const quantity =
        Number(item.quantity || 0);

      const sellingPrice =
        Number(item.price || 0);

      const conversionQuantity =
        Number(item.variantQuantity || 1);

      const purchasePrice =
        Number(item.purchasePrice || 0);

      // Le prix spécial est le prix de l'offre divisé par le nombre de paquets.
      // On recalcule toujours la ligne avec la quantité actuelle du ticket.
      const lineTotal = sellingPrice * quantity;
      const linePurchaseCost = purchasePrice * quantity;

      return {
        productId: item.productId,
        name: item.name,

        categoryName:
          item.categoryName || "Non classé",

        variantType: item.variantType,

        quantity,

        price: sellingPrice,
        sellingPrice,

        purchasePrice,

        basePurchasePrice:
          Number(item.basePurchasePrice || 0),

        variantQuantity:
          conversionQuantity,

        baseQuantity:
          quantity * conversionQuantity,

        stockUnit:
          item.stockUnit || "",

        lineTotal,

        linePurchaseCost,

        mixGroupId: item.mixGroupId || null,
        mixFormat: item.mixFormat || null,
        // Les nouveaux mélanges utilisent un prix spécial par paquet.
        // mixTotalPrice/mixTargetQuantity restent réservés aux anciennes ventes.
        mixPricingModel: item.mixPricingModel || null,
        mixOfferPrice: item.mixOfferPrice ?? null,
        mixPackageCount: item.mixPackageCount ?? null,
        mixOfferVariantType: item.mixOfferVariantType || null,

        profit: lineTotal - linePurchaseCost,
      };
    });

    // ==============================
    // TOTAUX
    // ==============================

    const totalPurchaseCost =
      saleItems.reduce(
        (sum, item) =>
          sum +
          Number(
            item.linePurchaseCost || 0
          ),
        0
      );

    const totalProfit =
      total - totalPurchaseCost;

    const changeAmount = creditCustomer ? 0 : received - total;
    const initialCollected = creditCustomer ? 0 : total;
    const remainingAmount = Math.max(0, total - initialCollected);

    // ==============================
    // IDENTIFIANT LOCAL UNIQUE
    // ==============================

    const offlineSaleId =
      typeof crypto !== "undefined" &&
      crypto.randomUUID
        ? crypto.randomUUID()
        : `offline-${Date.now()}-${Math.random()
            .toString(36)
            .slice(2)}`;

    // ==============================
    // CRÉER LA VENTE LOCALE
    // ==============================

    const offlineSale = {
      offlineSaleId,

      storeId,

      cashSessionId:
        cashSession.id,

      userId,
      userName,
      userRole,

      // Traçabilité de l'appareil qui a réalisé la vente.
      deviceId,
      deviceType,

      items: saleItems,

      stockByProduct,

      total,
      totalItems,
      totalPurchaseCost,
      profit: totalProfit,

      paymentMethod: creditCustomer ? "credit" : "cash",
      customerName: saleCustomerName,
      customerPhone: creditCustomer ? String(creditCustomer.phone || "").trim() : "",
      amountReceived: initialCollected,
      remainingAmount,
      paymentStatus: creditCustomer ? "unpaid" : "paid",
      paymentHistory: creditCustomer ? [] : [{ amount: total, method: "cash", paidAt: new Date().toISOString(), userId, userName, cashSessionId: cashSession.id }],
      changeAmount,

      status: "pending_sync",

      createdAt:
        new Date().toISOString(),
    };

    // ==============================
    // ENREGISTRER LOCALEMENT
    // ==============================

    const currentOfflineSales =
      getOfflineSales();

    const updatedOfflineSales = [
      ...currentOfflineSales,
      offlineSale,
    ];

    // Enregistrer d'abord dans la file de synchronisation.
    saveOfflineSales(updatedOfflineSales);
    // Puis dans l'historique local consultable sans réseau.
    try {
      persistLocalSale(offlineSale);
    } catch (historyError) {
      console.error("Historique local indisponible :", historyError);
      // La vente reste conservée dans la file de synchronisation.
    }

    // ==============================
    // DIMINUER LE STOCK À L'ÉCRAN
    // ==============================

    setProducts((currentProducts) =>
      currentProducts.map((product) => {
        const quantityToRemove =
          stockByProduct[product.id];

        if (!quantityToRemove) {
          return product;
        }

        return {
          ...product,

          stock:
            Number(product.stock || 0) -
            quantityToRemove,
        };
      })
    );

    // ==============================
    // AFFICHER LE REÇU
    // ==============================

    setLastSale({
      total,
      received: initialCollected,
      changeAmount,
      customerName: saleCustomerName,
      remainingAmount,
      paymentStatus: creditCustomer ? "unpaid" : "paid",

      items: [...ticket],

      totalItems,

      offline: true,

      offlineSaleId,
    });

    // La vente est enregistrée : vider immédiatement le panier.
    // Le reçu conserve ses propres copies des articles et du nom du client.
    setTicket([]);
    setTicketCustomerName("");
    setShowCreditForm(false);
    setCreditCustomerPhone("");
    setTicketStep("receipt");

    console.log(
      "🟠 Vente enregistrée hors connexion :",
      offlineSaleId
    );

    return true;
  } catch (error) {
    console.error(
      "Erreur vente hors connexion :",
      error
    );
    return false;
  } finally {
    setPaying(false);
  }
};


// ==============================
// SYNCHRONISER LES VENTES HORS LIGNE
// ==============================

const syncOfflineSales = async () => {
  // Pas de réseau ou synchronisation déjà en cours
  if (!navigator.onLine || syncBusyRef.current) return;
  syncBusyRef.current = true;
  const offlineSales = getOfflineSales();

  if (offlineSales.length === 0) {
    setPendingSalesCount(0);
    syncBusyRef.current = false;
    return;
  }
  setSyncProgress({ done: 0, total: offlineSales.length });
  setSyncNotice("");
  console.log(
    `🔄 Synchronisation de ${offlineSales.length} vente(s)...`
  );

  setSyncingSales(true);

  // On garde ici les ventes qui n'ont pas pu être synchronisées
  const remainingSales = [];
  const failed = {};
  let processed = 0;
  try {
    for (const sale of offlineSales) {
      try {
        // ==============================
        // IDENTIFIANT UNIQUE
        // ==============================

        if (!sale.offlineSaleId) {
          console.error(
            "Vente hors ligne sans identifiant :",
            sale
          );

          remainingSales.push(sale);
          failed[sale.offlineSaleId || `sans-id-${processed}`] = "Identifiant de vente manquant";
          continue;
        }

        const saleRef = doc(
          db,
          "sales",
          sale.offlineSaleId
        );

        const cashSessionRef = doc(
          db,
          "cashSessions",
          sale.cashSessionId
        );

        // ==============================
        // TRANSACTION FIRESTORE
        // ==============================

        await runTransaction(
          db,
          async (transaction) => {
            // --------------------------
            // Vérifier si déjà synchronisée
            // --------------------------

            const existingSaleSnapshot =
              await transaction.get(saleRef);

            if (existingSaleSnapshot.exists()) {
              console.log(
                "ℹ️ Vente déjà synchronisée :",
                sale.offlineSaleId
              );

              return;
            }

            // --------------------------
            // Vérifier les produits
            // --------------------------

            const productSnapshots = {};

            for (
              const [
                productId,
                quantityToRemove,
              ] of Object.entries(
                sale.stockByProduct || {}
              )
            ) {
              const productRef = doc(
                db,
                "products",
                productId
              );

              const productSnapshot =
                await transaction.get(
                  productRef
                );

              if (!productSnapshot.exists()) {
                throw new Error(
                  `SYNC_PRODUCT_NOT_FOUND|${productId}`
                );
              }

              const currentStock =
                Number(
                  productSnapshot.data()
                    .stock || 0
                );

              if (
                currentStock <
                Number(quantityToRemove)
              ) {
                throw new Error(
                  `SYNC_STOCK_INSUFFICIENT|${productId}|${currentStock}|${quantityToRemove}`
                );
              }

              productSnapshots[
                productId
              ] = {
                ref: productRef,
                currentStock,
                quantityToRemove:
                  Number(quantityToRemove),
              };
            }

            // --------------------------
            // Vérifier la caisse
            // --------------------------

            const cashSnapshot =
              await transaction.get(
                cashSessionRef
              );

            if (!cashSnapshot.exists()) {
              throw new Error(
                "SYNC_CASH_SESSION_NOT_FOUND"
              );
            }

            /*
             * Important :
             * une vente a pu être faite hors connexion
             * juste avant la fermeture de caisse.
             *
             * On autorise donc la synchronisation
             * même si la caisse est maintenant fermée,
             * tant que son document existe.
             */

            // --------------------------
            // Diminuer le stock
            // --------------------------

            Object.values(
              productSnapshots
            ).forEach((productData) => {
              transaction.update(
                productData.ref,
                {
                  stock:
                    productData.currentStock -
                    productData.quantityToRemove,

                  updatedAt:
                    serverTimestamp(),
                }
              );
            });

            // --------------------------
            // Créer la vente
            // --------------------------

            transaction.set(
              saleRef,
              {
                storeId:
                  sale.storeId,

                cashSessionId:
                  sale.cashSessionId,

                userId:
                  sale.userId,

                userName:
                  sale.userName,

                userRole:
                  sale.userRole,

                // Identité de l'appareil conservée après synchronisation.
                deviceId:
                  sale.deviceId || null,

                deviceType:
                  sale.deviceType || null,

                items:
                  sale.items || [],

                total:
                  Number(sale.total || 0),

                totalItems:
                  Number(
                    sale.totalItems || 0
                  ),

                totalPurchaseCost:
                  Number(
                    sale.totalPurchaseCost ||
                      0
                  ),

                profit:
                  Number(
                    sale.profit || 0
                  ),

                paymentMethod:
                  sale.paymentMethod ||
                  "cash",

                amountReceived:
                  Number(sale.amountReceived || 0),
                remainingAmount: Number(sale.remainingAmount ?? Math.max(0, Number(sale.total || 0) - Number(sale.amountReceived || 0))),
                paymentStatus: sale.paymentStatus || (Number(sale.amountReceived || 0) >= Number(sale.total || 0) ? "paid" : "unpaid"),
                customerName: sale.customerName || "",
                customerPhone: sale.customerPhone || "",
                paymentHistory: Array.isArray(sale.paymentHistory) ? sale.paymentHistory : [],

                changeAmount:
                  Number(
                    sale.changeAmount || 0
                  ),

                status: "completed",

                // Permet de savoir que
                // cette vente vient du mode offline
                wasOffline: true,

                offlineSaleId:
                  sale.offlineSaleId,

                // Heure réelle de la vente
                offlineCreatedAt:
                  sale.createdAt,

                // Heure de synchronisation Firebase
                createdAt:
                  serverTimestamp(),

                syncedAt:
                  serverTimestamp(),
              }
            );

            // --------------------------
            // Mettre à jour la caisse
            // --------------------------

            transaction.update(
              cashSessionRef,
              {
                totalSales:
                  Number(
                    cashSnapshot.data()
                      .totalSales || 0
                  ) +
                  Number(sale.amountReceived || 0),

                numberOfSales:
                  Number(
                    cashSnapshot.data()
                      .numberOfSales || 0
                  ) + 1,

                updatedAt:
                  serverTimestamp(),
              }
            );
          }
        );

        try {
          persistLocalSale({ ...sale, status: "completed", syncedLocallyAt: new Date().toISOString() });
        } catch (historyError) {
          console.warn("Impossible d'actualiser l'historique local :", historyError);
        }
        console.log(
          "✅ Vente synchronisée :",
          sale.offlineSaleId
        );
      } catch (error) {
        console.error(
          "❌ Synchronisation impossible :",
          sale.offlineSaleId,
          error
        );

        // Cette vente reste sur le téléphone.
        remainingSales.push(sale);
        failed[sale.offlineSaleId || `sans-id-${processed}`] = getSyncErrorLabel(error);

        /*
         * Si Internet vient encore de disparaître,
         * inutile de tenter les ventes suivantes.
         */
        if (!navigator.onLine) {
          const currentIndex =
            offlineSales.indexOf(sale);

          remainingSales.push(
            ...offlineSales.slice(
              currentIndex + 1
            )
          );

          break;
        }
      } finally {
        processed += 1;
        setSyncProgress({ done: processed, total: offlineSales.length });
      }
    }
    setSyncErrors(failed);
    if (Object.keys(failed).length) setSyncNotice("Certaines ventes nécessitent une nouvelle tentative ou une intervention de l'administrateur.");
    // ==============================
    // CONSERVER UNIQUEMENT LES ÉCHECS
    // ==============================

    // Une autre vente peut être ajoutée pendant la synchronisation :
    // ne jamais effacer ces nouvelles ventes.
    const attemptedIds = new Set(offlineSales.map((sale) => sale.offlineSaleId));
    const newlyAdded = getOfflineSales().filter(
      (sale) => !attemptedIds.has(sale.offlineSaleId)
    );
    saveOfflineSales([...remainingSales, ...newlyAdded]);

    if (remainingSales.length === 0) {
      console.log(
        "🟢 Toutes les ventes sont synchronisées."
      );
    } else {
      console.log(
        `🟡 ${remainingSales.length} vente(s) restent en attente.`
      );
    }
  } finally {
    syncBusyRef.current = false;
    setSyncingSales(false);
  }
}; 

// ==============================
// SYNCHRONISATION AUTOMATIQUE
// ==============================

useEffect(() => {
  if (!isOnline) {
    return;
  }

  const offlineSales = getOfflineSales();

  if (offlineSales.length === 0) {
    return;
  }

  syncOfflineSales();
}, [isOnline]);

  // ==============================
  // VALIDER LE PAIEMENT ESPÈCES
  // ==============================

  const handlePayment = async () => {
    if (paying) return;

    const received = Number(cashReceived || 0);

    // Toujours enregistrer la vente localement en premier.
    // Le paiement reste donc utilisable même sans accès réel à Firebase.
    const savedLocally = await handleOfflinePayment(received);

    if (!savedLocally) {
      return;
    }

    // Si un réseau est disponible, tenter la synchronisation après
    // l'enregistrement local. En cas d'échec, la vente reste en attente.
    if (navigator.onLine) {
      setTimeout(() => {
        syncOfflineSales();
      }, 0);
    }
  };

  const handleCreditSale = async () => {
    if (paying) return;
    const name = ticketCustomerName.trim();
    if (!name) {
      alert("Veuillez saisir le nom du client.");
      return;
    }
    const saved = await handleOfflinePayment(0, {
      name,
      phone: creditCustomerPhone,
    });
    if (saved && navigator.onLine) {
      setTimeout(() => syncOfflineSales(), 0);
    }
  };

  const startNewSale = () => {
    setTicket([]);
    setCashReceived("");
    setShowCreditForm(false);
    setTicketCustomerName("");
    setCreditCustomerPhone("");
    setLastSale(null);
    setTicketStep("ticket");
    setShowTicket(false);
  };

  const printReceipt = async () => {
    if (!lastSale) return;

    const defaultStoreInfo = {
      storeName: session?.storeName?.trim() || "MON MAGASIN",
      phone: "",
      address: "",
      currency: "FC",
    };
    let storeInfo = { ...defaultStoreInfo };
    const storeSettingsKey = `stockManagerStoreSettings:${storeId}`;

    // Utiliser d'abord le cache : l'impression reste possible hors connexion.
    try {
      const cachedSettings = localStorage.getItem(storeSettingsKey);
      if (cachedSettings) {
        const parsed = JSON.parse(cachedSettings);
        storeInfo = {
          ...storeInfo,
          ...parsed,
          storeName: parsed.storeName?.trim() || defaultStoreInfo.storeName,
          phone: parsed.phone?.trim() || "",
          address: parsed.address?.trim() || "",
          currency: parsed.currency?.trim() || "FC",
        };
      }
    } catch (error) {
      console.warn("Cache des paramètres du magasin illisible :", error);
    }

    // Actualiser les informations depuis Firebase lorsque la connexion existe.
    try {
      if (storeId && navigator.onLine) {
        const [settingsSnapshot, userSnapshot] = await Promise.all([
          getDoc(doc(db, "settings", storeId)),
          connectedUserId ? getDoc(doc(db, "users", connectedUserId)) : Promise.resolve(null),
        ]);
        const settings = settingsSnapshot?.exists() ? settingsSnapshot.data() : {};
        const userData = userSnapshot?.exists() ? userSnapshot.data() : {};
        storeInfo = {
          storeName: userData.storeName?.trim() || settings.storeName?.trim() || session?.storeName?.trim() || defaultStoreInfo.storeName,
          phone: settings.phone?.trim() || userData.phone?.trim() || "",
          address: settings.address?.trim() || userData.address?.trim() || "",
          currency: settings.currency?.trim() || "FC",
        };
        localStorage.setItem(storeSettingsKey, JSON.stringify(storeInfo));
      }
    } catch (error) {
      console.warn("Informations du magasin indisponibles, utilisation du cache :", error);
      // Si Firebase ne répond pas, conserver le nom commercial de la session.
      if (!storeInfo.storeName || storeInfo.storeName === "MON MAGASIN") {
        storeInfo.storeName = session?.storeName?.trim() || defaultStoreInfo.storeName;
      }
    }

    const currency = storeInfo.currency || "FC";
    const formatMoney = (value) => `${Number(value || 0).toLocaleString("fr-FR")} ${currency}`;
    const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[char]);
    const now = new Date();
    const dateText = now.toLocaleDateString("fr-FR");
    const timeText = now.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
    const transactionNumber = String(lastSale.offlineSaleId || lastSale.saleId || `V-${now.getTime()}`).slice(-14).toUpperCase();
    const rows = (lastSale.items || []).map((item) => {
      const quantity = Number(item.quantity || 0);
      const price = Number(item.price || 0);
      const label = `${quantity} x ${item.name || "Article"}${item.variantType ? ` (${item.variantType})` : ""}`;
      return `<div class="item"><div class="item-name">${escapeHtml(label)}</div><div class="line"><span>${formatMoney(price)} / unité</span><b>${formatMoney(quantity * price)}</b></div></div>`;
    }).join("");
    const storeContact = [
      storeInfo.address ? `<div class="center">${escapeHtml(storeInfo.address)}</div>` : "",
      storeInfo.phone ? `<div class="center">Tél : ${escapeHtml(storeInfo.phone)}</div>` : "",
    ].join("");
    const html = `<!doctype html><html><head><meta charset="UTF-8"/><style>
      @page { size: 58mm auto; margin: 0; }
      * { box-sizing: border-box; }
      html, body { margin: 0; padding: 0; width: 58mm; background: #fff; color: #000; }
      body { width: 58mm; padding: 3mm 2.5mm; font: 10.5px/1.35 "Courier New", monospace; }
      .center { text-align: center; }
      .store-name { text-align: center; font-size: 15px; font-weight: 900; margin: 2px 0 5px; overflow-wrap: anywhere; }
      .muted { color: #333; }
      .line { display: flex; justify-content: space-between; align-items: flex-start; gap: 5px; }
      .line span:last-child, .line b { text-align: right; white-space: nowrap; }
      .meta { margin: 2px 0; }
      .item { margin: 5px 0; }
      .item-name { font-weight: 700; overflow-wrap: anywhere; }
      hr { border: 0; border-top: 1px dashed #555; margin: 7px 0; }
      .total { font-size: 14px; font-weight: 900; margin: 7px 0; }
      .thanks { font-weight: 700; margin-top: 10px; }
    </style></head><body>
      <div class="store-name">${escapeHtml(storeInfo.storeName)}</div>
      ${storeContact}
      <hr/>
      <div class="line meta"><span>DATE : ${escapeHtml(dateText)}</span><span>HEURE : ${escapeHtml(timeText)}</span></div>
      <div class="meta">CAISSIER : ${escapeHtml(userName)}</div>
      <div class="meta">N° TRANSACTION : ${escapeHtml(transactionNumber)}</div>
      <hr/>${rows}<hr/>
      <div class="line total"><span>TOTAL</span><span>${formatMoney(lastSale.total)}</span></div>
      ${lastSale.customerName ? `<div class="line"><span>CLIENT</span><span>${lastSale.customerName}</span></div>` : ""}
      <div class="line"><span>ENCAISSÉ</span><span>${formatMoney(lastSale.received)}</span></div>
      ${lastSale.remainingAmount > 0 ? `<div class="line"><span>RESTE À PAYER</span><span>${formatMoney(lastSale.remainingAmount)}</span></div>` : ""}
      <div class="line"><span>MONNAIE</span><span>${formatMoney(lastSale.changeAmount)}</span></div>
      <hr/><div class="center thanks">MERCI POUR VOTRE ACHAT !</div>
      <div class="center">À bientôt !</div>
      <div class="center muted" style="margin-top:8px">${escapeHtml(transactionNumber)}</div>
    </body></html>`;

    try {
      if (Capacitor.isNativePlatform()) {
        const address = localStorage.getItem(`stockManagerBluetoothPrinter:${storeId}`);
        if (!address) {
          window.alert("Aucune imprimante Bluetooth sélectionnée. Ouvrez Paramètres > Imprimante Bluetooth pour la choisir.");
          return;
        }
        // Ticket ESC/POS pour rouleau thermique de 58 mm (environ 32 caractères).
        const clean = (value) => String(value ?? "")
          .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
          .replace(/[^\x20-\x7E]/g, "?");
        const width = 32;
        const money = (value) => `${Math.round(Number(value || 0)).toLocaleString("en-US").replace(/,/g, " ")} ${currency}`;
        const line = (left, right) => {
          const a = clean(left);
          const b = clean(right);
          if (a.length + b.length + 1 > width) return `${a}\n${b.padStart(width)}\n`;
          return a + " ".repeat(width - a.length - b.length) + b + "\n";
        };
        const wrap = (value) => {
          const words = clean(value).split(/\s+/);
          const lines = [];
          let current = "";
          for (const word of words) {
            if (!word) continue;
            if (current && current.length + word.length + 1 > width) {
              lines.push(current);
              current = "";
            }
            if (word.length > width) {
              if (current) lines.push(current);
              current = "";
              for (let i = 0; i < word.length; i += width) lines.push(word.slice(i, i + width));
            } else current = current ? `${current} ${word}` : word;
          }
          if (current) lines.push(current);
          return lines.join("\n");
        };
        const separator = "--------------------------------";
        const receiptLines = [
          wrap(storeInfo.storeName),
          ...(storeInfo.address ? [wrap(storeInfo.address)] : []),
          ...(storeInfo.phone ? [wrap(`Tel: ${storeInfo.phone}`)] : []),
          separator,
          line(`DATE: ${dateText}`, `HEURE: ${timeText}`),
          wrap(`CAISSIER: ${userName}`),
          wrap(`TRANS #: ${transactionNumber}`),
          separator,
        ];
        for (const item of lastSale.items || []) {
          const quantity = Number(item.quantity || 0);
          const price = Number(item.price || 0);
          receiptLines.push(wrap(`${quantity} x ${item.name || "Article"}${item.variantType ? ` (${item.variantType})` : ""}`));
          receiptLines.push(line(money(price), money(quantity * price)));
        }
        receiptLines.push(separator);
        receiptLines.push(line("TOTAL", money(lastSale.total)));
        if (lastSale.customerName) receiptLines.push(line("CLIENT", lastSale.customerName));
        receiptLines.push(line("ENCAISSE", money(lastSale.received)));
        if (lastSale.remainingAmount > 0) receiptLines.push(line("RESTE A PAYER", money(lastSale.remainingAmount)));
        receiptLines.push(line("MONNAIE", money(lastSale.changeAmount)));
        receiptLines.push(separator, "", "       MERCI POUR VOTRE", "            ACHAT !", "", wrap(transactionNumber), "", "", "");
        await ReceiptPrinter.printBluetoothReceipt({ address, text: receiptLines.join("\n") });
      } else {
        const printWindow = window.open("", "_blank", "width=420,height=700");
        if (!printWindow) {
          window.alert("Autorisez les fenêtres pop-up pour imprimer le ticket.");
          return;
        }
        printWindow.document.open();
        printWindow.document.write(html);
        printWindow.document.close();
        printWindow.focus();
        printWindow.onload = () => printWindow.print();
      }
    } catch (error) {
      console.error("Impression du ticket impossible :", error);
      window.alert((error?.message || "Impression impossible.") + "\nVérifiez l'imprimante et les paramètres Bluetooth.");
    }
  };

  // ==============================
  // STOCK
  // ==============================

  const getStockClass = (
    product
  ) => {
    const stock = Number(
      product.stock || 0
    );

    const alertStock = Number(
      product.alertStock || 0
    );

    if (stock <= 0) {
      return styles.outOfStock;
    }

    if (
      alertStock > 0 &&
      stock <= alertStock
    ) {
      return styles.lowStock;
    }

    return styles.stock;
  };

  // ==============================
  // PRIX PRODUIT SANS VARIANTE
  // ==============================

  const getProductPrice = (
    product
  ) => {
    return Number(
      product.price ??
        product.sellingPrice ??
        0
    );
  };

  // ==============================
  // INFORMATIONS VARIANTE SÉLECTIONNÉE
  // ==============================

  const selectedVariantPrice =
    Number(
      selectedVariant?.price || 0
    );

  const selectedVariantConversion =
    Number(
      selectedVariant?.quantity || 1
    );

  const variantTotal =
    selectedVariantPrice *
    variantQuantity;

  const variantBaseQuantity =
    selectedVariantConversion *
    variantQuantity;

  const variantMaxQuantity =
    selectedProduct &&
    selectedVariant
      ? Math.floor(
          Number(
            selectedProduct.stock ||
              0
          ) /
            selectedVariantConversion
        )
      : 0;

  // ==============================
  // ÉCRAN DE CHARGEMENT CAISSE
  // ==============================

  if (
    !session ||
    (cashLoading && !posChoosingUser) || usersLoading
  ) {
    return (
      <div
        className={
          styles.cashAccessScreen
        }
      >
        <div
          className={
            styles.cashAccessCard
          }
        >
          <div
            className={
              styles.cashLoadingIcon
            }
          >
            🧾
          </div>

          <h2>
            Vérification de la caisse
          </h2>

          <p>
            Vérification de votre
            session de caisse...
          </p>
        </div>
      </div>
    );
  }

  // ==============================
  // CAISSE FERMÉE
  // ==============================

  if (!cashSession) {
    return (
      <div
        className={
          styles.cashAccessScreen
        }
      >
        <div
          className={
            styles.cashAccessCard
          }
        >
          <div
            className={
              styles.cashClosedIcon
            }
          >
            🧾
          </div>

          <div
            className={
              styles.cashStatusClosed
            }
          >
            CAISSE FERMÉE
          </div>

          <h1>
            Ouvrir la caisse
          </h1>

          <p
            className={
              styles.cashDescription
            }
          >
            Bonjour{" "}
            <strong>
              {userName}
            </strong>
            . Vous devez ouvrir
            votre caisse avant de
            commencer les ventes.
          </p>

          <div
            className={
              styles.cashUserInfo
            }
          >
            <div>
              <span>
                Utilisateur
              </span>

              <strong>{userName}</strong>
            </div>

            <div>
              <span>
                Rôle
              </span>

              <strong>
                {userRole}
              </strong>
            </div>
          </div>

          {usersError && <p role="alert" style={{ color: "#b91c1c" }}>{usersError}</p>}
          <div style={{ textAlign: "left", marginBottom: 18 }}>
            <label htmlFor="openingAmount" style={{ display: "block", fontSize: 13, fontWeight: 700, marginBottom: 8 }}>
              Fonds de caisse initial (FC)
            </label>
            <input
              id="openingAmount"
              type="number"
              inputMode="decimal"
              min="0"
              step="any"
              value={openingAmount}
              onChange={(event) => {
                setOpeningAmount(event.target.value);
                setOpeningAmountError("");
              }}
              placeholder="Ex. 20000 (ou 0)"
              disabled={openingCash}
              style={{ width: "100%", height: 46, padding: "0 12px", border: "1px solid #cbd5e1", borderRadius: 10, fontSize: 16, background: "#fff" }}
            />
            <p style={{ fontSize: 12, color: "#64748b", margin: "8px 0 0" }}>
              Saisissez l'argent déjà présent dans le tiroir avant les ventes.
            </p>
            {openingAmountError && (
              <p role="alert" style={{ color: "#b91c1c", fontSize: 12, marginTop: 8 }}>
                {openingAmountError}
              </p>
            )}
          </div>

          <button
            type="button"
            className={
              styles.openCashButton
            }
            onClick={
              openCashRegister
            }
            disabled={openingCash || !selectedCashierId || usersLoading}
          >
            {openingCash
              ? "Ouverture..."
              : "Ouvrir la caisse"}
          </button>
        </div>
      </div>
    );
  }

  // ==============================
  // POS
  // ==============================

  return (
    <div className={styles.pos}>

      {showPrinterSettings && <div role="dialog" aria-modal="true" aria-label="Configuration imprimante" style={{position:"fixed",inset:0,zIndex:10000,background:"#000a",display:"grid",placeItems:"center",padding:16}}>
        <section style={{width:"100%",maxWidth:430,maxHeight:"90vh",overflowY:"auto",background:"#fff",color:"#111827",borderRadius:16,padding:20}}>
          <h2>🖨️ Configuration imprimante</h2>
          <p style={{fontSize:13}}>Choisissez l'imprimante Bluetooth associée au Q2i.</p>
          <button type="button" disabled={printerBusy} onClick={searchPrinters}>Rechercher les appareils Bluetooth</button>
          <label style={{display:"block",marginTop:16,marginBottom:6}}>Imprimante sélectionnée</label>
          <select style={{width:"100%",padding:12}} value={printerAddress} onChange={e => {
            const address = e.target.value; setPrinterAddress(address);
            if (address) localStorage.setItem(printerKey,address); else localStorage.removeItem(printerKey);
          }}>
            <option value="">Sélectionner une imprimante...</option>
            {printerAddress && !printerDevices.some(d => d.address === printerAddress) && <option value={printerAddress}>Imprimante enregistrée ({printerAddress})</option>}
            {printerDevices.map(d => <option key={d.address} value={d.address}>{d.name} — {d.address}</option>)}
          </select>
          <label style={{display:"flex",alignItems:"center",gap:10,marginTop:18}}>
            <input type="checkbox" checked={autoPrint} onChange={e => {setAutoPrint(e.target.checked);localStorage.setItem(autoPrintKey,String(e.target.checked));}} />
            Impression automatique après paiement (préférence)
          </label>
          <p style={{fontSize:12,color:"#6b7280"}}>La préférence est enregistrée sur ce terminal. L'impression automatique sera activée lors de son raccordement au flux de paiement.</p>
          <button type="button" disabled={printerBusy || !printerAddress} onClick={testPrinter}>Imprimer un ticket de test</button>
          {printerNotice && <p role="status" style={{fontSize:13}}>{printerNotice}</p>}
          <div style={{marginTop:18}}><button type="button" onClick={() => setShowPrinterSettings(false)}>Fermer</button></div>
        </section>
      </div>}
      {leavingStore && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Se déconnecter du magasin"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 10001,
            background: "#000a",
            display: "grid",
            placeItems: "center",
            padding: 16
          }}
        >
          <section style={{
            width: "100%",
            maxWidth: 400,
            background: "#fff",
            color: "#111827",
            borderRadius: 16,
            padding: 20
          }}>
            <h2>Se déconnecter du magasin</h2>
            <p>
              {cashSession?.id
                ? "Votre caisse est ouverte : vous serez envoyé vers la clôture. Après une clôture réussie, la session sera fermée et vous reviendrez à la page de connexion."
                : "Vous allez revenir à la page de connexion pour accéder à un autre magasin."}
              {" "}Les ventes hors connexion et l'historique local ne seront pas supprimés.
            </p>
            <div style={{ display: "flex", gap: 10 }}>
              <button
                type="button"
                disabled={logoutBusy}
                onClick={() => setLeavingStore(false)}
              >
                Annuler
              </button>
              <button
                type="button"
                disabled={logoutBusy}
                onClick={disconnectStore}
              >
                {logoutBusy ? "Déconnexion..." : "Confirmer la déconnexion"}
              </button>
            </div>
          </section>
        </div>
      )}

      {/* HEADER */}

      <header
        className={styles.header}
      >
        {/* Retour à la page précédente, sans fermer la caisse */}

        <div className={styles.posMenuWrapper}>
  <button
    type="button"
    className={styles.menu}
    onClick={() =>
      setShowPosMenu((current) => !current)
    }
  >
    ☰
  </button>

  {showPosMenu && (
    <div className={styles.posDropdownMenu}>
      <button
        type="button"
        onClick={() =>
          navigateAwayFromPOS("/sales-history")
        }
      >

        <div>
          <strong>Historique des ventes</strong>
          <small>Consulter les ventes effectuées</small>
        </div>
      </button>

      {session?.permissions?.expenses === true || isAdminSession ? (
      <button
        type="button"
        onClick={() =>
          navigateAwayFromPOS("/expenses")
        }
      >

        <div>
          <strong>Dépenses</strong>
          <small>Ajouter et consulter les dépenses</small>
        </div>
      </button>
      ) : null}

      <button type="button" onClick={() => { setShowPosMenu(false); setShowSyncCenter(true); }}>
        <div><strong> Synchronisation {pendingSalesCount ? `(${pendingSalesCount})` : ""}</strong>
        <small>Progression, erreurs et nouvelles tentatives</small></div>
      </button>

      <button
        type="button"
        onClick={() => {
          if (syncBusyRef.current || getOfflineSales().length) {
            setShowPosMenu(false);
            setShowSyncCenter(true);
            alert("Synchronisez toutes les ventes avant la clôture.");
            return;
          }
          if (!navigator.onLine) {
            alert("Une connexion Internet est nécessaire pour clôturer la caisse.");
            return;
          }
          navigateAwayFromPOS("/cash-closing");
        }}
      >

        <div>
          <strong>Clôture de caisse</strong>
          <small>Voir le résumé et fermer la caisse</small>
        </div>
      </button>


      <button type="button" onClick={openPrinterSettings}>
        <div><strong> Configuration imprimante</strong><small>Bluetooth, sélection et ticket de test</small></div>
      </button>
      {isAdminSession && <button type="button" onClick={() => { setShowPosMenu(false); setLeavingStore(true); }}>
        <div><strong>Se déconnecter du magasin</strong><small>Retour à la connexion email / mot de passe</small></div>
      </button>}

  {Capacitor.isNativePlatform() && <button
  type="button"
  onClick={lockPOS}
>
  <div>
    <strong>
      Verrouiller le POS
    </strong>

    <small>
      Sécuriser temporairement la caisse
    </small>
  </div>
</button>}
    </div>
  )}
</div>

        <div
          className={styles.title}
        >
          <span>
            Point de vente
          </span>

          <small
            className={
              styles.cashOpenIndicator
            }
          >
            {isOnline
              ? "🟢 En ligne"
              : "🟠 Hors connexion"}
          </small>
        </div>

        <button
          type="button"
          className={
            styles.ticketButtonHeader
          }
          onClick={openTicket}
        >
          🧾

          {totalItems > 0 && (
            <span
              className={
                styles.headerTicketCount
              }
            >
              {totalItems}
            </span>
          )}
        </button>
      </header>


      {showSyncCenter && (
        <div role="dialog" aria-modal="true" aria-label="Centre de synchronisation"
          style={{position:"fixed",inset:0,zIndex:9999,background:"rgba(0,0,0,.65)",display:"flex",alignItems:"center",justifyContent:"center",padding:16}}>
          <div style={{background:"white",color:"#222",borderRadius:14,padding:20,width:"min(100%,540px)",maxHeight:"85vh",overflowY:"auto"}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
              <h2 style={{margin:0}}>☁️ Centre de synchronisation</h2>
              <button type="button" onClick={() => setShowSyncCenter(false)} style={{padding:8}}>✕</button>
            </div>
            <p>{isOnline ? "🟢 Réseau disponible" : "🟠 Hors connexion"}</p>
            <p><strong>{syncingSales ? "Synchronisation en cours" : pendingSalesCount ? "Ventes à synchroniser" : "Toutes les ventes locales ont été envoyées"}</strong></p>
            {syncProgress.total > 0 && <>
              <progress max={syncProgress.total} value={syncProgress.done} style={{width:"100%",height:16}} />
              <p>{syncProgress.done} / {syncProgress.total} ventes traitées (y compris les échecs)</p>
            </>}
            <p><strong>En attente :</strong> {pendingSalesCount}</p>
            <p><strong>Erreurs détectées :</strong> {Object.keys(syncErrors).length}</p>
            {syncNotice && <p style={{color:"#a44"}}>{syncNotice}</p>}
            {Object.entries(syncErrors).map(([id, message]) => (
              <div key={id} style={{border:"1px solid #e5b3b3",padding:10,borderRadius:8,marginBottom:8}}>
                <strong>Vente {id.slice(0,12)}…</strong><p style={{margin:"4px 0"}}>{message}</p>
              </div>
            ))}
            <button type="button" disabled={!isOnline || syncingSales || !pendingSalesCount}
              onClick={() => syncOfflineSales()}
              style={{padding:12,width:"100%",background:"#1769aa",color:"white",border:0,borderRadius:8,opacity:(!isOnline || syncingSales || !pendingSalesCount)?0.5:1}}>
              {syncingSales ? "Synchronisation en cours…" : "🔄 Réessayer la synchronisation"}
            </button>
            <p style={{fontSize:12,marginBottom:0}}>Les ventes en conflit sont conservées. Ne les recommencez pas. Un conflit de stock nécessite une régularisation par l'administrateur.</p>
          </div>
        </div>
      )}

      {/* INFORMATIONS CAISSE */}

      <section
        className={
          styles.cashInfoBar
        }
      >
        <div>
          <span>
            🟢 Caisse ouverte
          </span>

          <strong>
            {userName}
          </strong>
        </div>

        <div>
          <span>
            Ouverture
          </span>

          <strong>
            {formatTime(
              cashSession.openedAt
            )}
          </strong>
        </div>

        <button
	className={
            styles.closeCashButton
          }
        type="button"
        onClick={() =>
          navigateAwayFromPOS("/cash-closing")
        }
      >
Clôture de caisse
</button>
      </section>


      {/* BAR RE TICKET / PAIEMENT */}

      <section
        className={
          styles.paymentBar
        }
      >
        <button
          type="button"
          className={
            styles.openTickets
          }
          onClick={openTicket}
        >
          <span>
            TICKET
          </span>

          <strong>
            {totalItems} article
            {totalItems > 1
              ? "s"
              : ""}
          </strong>
        </button>

        <button
          type="button"
          className={
            styles.payment
          }
          onClick={() => {
            if (ticket.length === 0) {
              openTicket();
              return;
            }
            setShowTicket(true);
            setCashReceived(String(total));
            setTicketStep("payment");
          }}
        >
          <span>
            TOTAL
          </span>

          <strong>
            {total.toLocaleString(
              "fr-FR"
            )}{" "}
            FC
          </strong>
        </button>
      </section>


      {/* RECHERCHE */}

      <section
        className={styles.searchBar}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          width: "100%",
          boxSizing: "border-box",
          flexWrap: "nowrap",
        }}
      >
        <input
          type="text"
          placeholder="Rechercher un produit..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{
            flex: "1 1 0",
            minWidth: 0,
            width: "auto",
            boxSizing: "border-box",
          }}
        />

        <select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className={styles.category}
          style={{
            flex: "0 0 155px",
            width: 155,
            minWidth: 0,
            boxSizing: "border-box",
          }}
        >
          {categories.map(
            (cat) => (
              <option
                key={cat}
                value={cat}
              >
                {cat}
              </option>
            )
          )}
        </select>

       
      </section>

      <div style={{ padding: "0 12px 12px", display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
        <button
          type="button"
          onClick={openMixModal}
          disabled={!cashSession}
          style={{
            border: 0, borderRadius: 10, padding: "11px 16px",
            background: "#6d28d9", color: "#fff", fontWeight: 700,
            cursor: cashSession ? "pointer" : "not-allowed",
            opacity: cashSession ? 1 : 0.55
          }}
        >
          ⇄ Vente par mélange
        </button>
      </div>

      {/* PRODUITS */}

      <main
        className={
          styles.productsSection
        }
      >
        <div
          className={
            styles.sectionTitle
          }
        >

        </div>

        <div
          className={
            styles.products
          }
        >
          {loading && (
            <div
              className={
                styles.message
              }
            >
              Chargement des
              produits...
            </div>
          )}

          {!loading &&
            filteredProducts.length ===
              0 && (
              <div
                className={
                  styles.message
                }
              >
                Aucun produit
                trouvé
              </div>
            )}

          {!loading &&
            filteredProducts.map(
              (product) => {
                const variants =
                  getValidVariants(
                    product
                  );

                const stock =
                  Number(
                    product.stock || 0
                  );

                const hasVariants =
                  variants.length >
                  0;

                const disabled =
                  stock <= 0;

                return (
                  <button
                    type="button"
                    key={
                      product.id
                    }
                    className={`${styles.product} ${
                      disabled
                        ? styles.productDisabled
                        : ""
                    }`}
                    disabled={
                      disabled
                    }
                    onClick={() =>
                      handleProductClick(
                        product
                      )
                    }
                  >
                    <div
                      className={
                        styles.productImage
                      }
                    >
                      {product.image ? (
                        <img
                          src={
                            product.image
                          }
                          alt={
                            product.productName
                          }
                        />
                      ) : (
                        <div
                          className={
                            styles.noImage
                          }
                        >
                          📦
                        </div>
                      )}
                    </div>

                    <div
                      className={
                        styles.productInfo
                      }
                    >
                      <div
                        className={
                          styles.productName
                        }
                      >
                        {
                          product.productName
                        }
                      </div>

                      {!hasVariants && (
                        <div
                          className={
                            styles.productPrice
                          }
                        >
                          {getProductPrice(
                            product
                          ).toLocaleString(
                            "fr-FR"
                          )}{" "}
                          FC
                        </div>
                      )}

                      {hasVariants && (
                        <div
                          className={
                            styles.variantHint
                          }
                        >
                          Choisir une
                          variante
                        </div>
                      )}

                      <div
                        className={
                          getStockClass(
                            product
                          )
                        }
                      >
                        Stock :{" "}
                        {stock}{" "}
                        {product.stockUnit ||
                          ""}
                      </div>
                    </div>
                  </button>
                );
              }
            )}
        </div>
      </main>


      {/* =================================
          MODAL VENTE PAR MÉLANGE
      ================================= */}
      {showMixModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Vente par mélange"
          onClick={() => setShowMixModal(false)}
          style={{
            position: "fixed", inset: 0, zIndex: 10010,
            background: "rgba(15,23,42,.65)", display: "flex",
            alignItems: "center", justifyContent: "center", padding: 12
          }}
        >
          <section
            onClick={(event) => event.stopPropagation()}
            style={{
              width: "min(100%, 650px)", maxHeight: "90vh", overflowY: "auto",
              background: "#fff", color: "#172033", borderRadius: 16, padding: 18
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
              <div>
                <h2 style={{ margin: 0 }}>Vente par mélange</h2>
                <p style={{ margin: "5px 0 0", color: "#64748b", fontSize: 13 }}>
                  Mélangez plusieurs produits ayant le même prix.
                </p>
              </div>
              <button type="button" onClick={() => setShowMixModal(false)} style={{ border: 0, background: "#eef2f7", borderRadius: 8, padding: "8px 12px" }}>✕</button>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: 10, margin: "18px 0 12px" }}>
              <label style={{ display: "grid", gap: 5, fontSize: 13, color: "#475569", fontWeight: 700 }}>
                Nombre de paquets à composer
                <input
                  type="number"
                  min="2"
                  step="1"
                  value={mixTargetDraft}
                  list="mix-target-suggestions"
                  onChange={(event) => {
                    const value = event.target.value;
                    setMixTargetDraft(value);
                    // Mettre à jour les produits proposés dès la saisie du nombre.
                    // On efface les anciennes sélections, car elles correspondent
                    // potentiellement à une autre taille d'offre.
                    if (/^\d+$/.test(value) && Number(value) >= 2) {
                      const nextTarget = Math.floor(Number(value));
                      if (nextTarget !== mixTargetQuantity) {
                        setMixTargetQuantity(nextTarget);
                        setMixSelection({});
                        setMixQuantityDrafts({});
                        setMixNotice("");
                      }
                    }
                  }}
                  onBlur={() => {
                    const nextTarget = Math.max(2, Math.floor(Number(mixTargetDraft) || 2));
                    setMixTargetQuantity(nextTarget);
                    setMixTargetDraft(String(nextTarget));
                    setMixSelection({});
                    setMixQuantityDrafts({});
                    setMixNotice("");
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur();
                  }}
                  style={{ width: "100%", boxSizing: "border-box", padding: 11, border: "1px solid #cbd5e1", borderRadius: 8 }}
                />
                <datalist id="mix-target-suggestions">
                  {mixTargetSuggestions.map((count) => (
                    <option key={count} value={count} />
                  ))}
                </datalist>
              </label>
              <p style={{ fontSize: 12, color: "#64748b", margin: 0 }}>
                Saisissez le nombre de paquets ou choisissez une suggestion. Les produits compatibles s'affichent automatiquement. Par exemple, 11 paquets correspondent à 132 bouteilles si la variante est enregistrée ainsi. Les produits proposés doivent avoir le même prix d'offre.
              </p>
            </div>

            <input
              type="search"
              value={mixSearch}
              onChange={(event) => setMixSearch(event.target.value)}
              placeholder="Rechercher un produit..."
              style={{ width: "100%", boxSizing: "border-box", padding: 12, border: "1px solid #cbd5e1", borderRadius: 9, marginBottom: 10 }}
            />

            <div style={{ background: "#f1f5f9", borderRadius: 8, padding: 10, fontSize: 13, marginBottom: 12 }}>
              Paquets sélectionnés : <strong>{Object.values(mixSelection).reduce((sum, quantity) => sum + Number(quantity || 0), 0)} / {mixTargetQuantity}</strong>
              {getMixReferencePrice() !== null && (
                <> · Prix de l'offre : <strong>{getMixReferencePrice().toLocaleString("fr-FR")} FC</strong> · Prix par paquet : <strong>{(getMixReferencePrice() / Math.max(1, Number(mixTargetQuantity || 1))).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} FC</strong></>
              )}
            </div>

            <div style={{ display: "grid", gap: 8 }}>
              {mixProducts.map((product) => {
                const option = getMixSaleOption(product, "paquet", mixTargetQuantity);
                const offerPrice = Number(option?.price || 0);
                const packageCount = getPackageCountFromVariant(option);
                const conversion = packageCount > 0 ? Number(option?.quantity || 0) / packageCount : 0;
                const alreadyInTicket = ticket
                  .filter((item) => item.productId === product.id)
                  .reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.variantQuantity || 1), 0);
                const availableBaseStock = Math.max(0, Number(product.stock || 0) - alreadyInTicket);
                const maxQuantity = conversion > 0 ? Math.floor(availableBaseStock / conversion) : 0;
                const referencePrice = getMixReferencePrice();
                const priceMismatch = referencePrice !== null && Math.abs(offerPrice - referencePrice) > 0.000001;
                const isSelected = Boolean(mixSelection[product.id]);
                return (
                  <div key={product.id} style={{
                    display: "flex", alignItems: "center", gap: 10,
                    border: isSelected ? "2px solid #7c3aed" : "1px solid #e2e8f0",
                    background: isSelected ? "#faf5ff" : "#fff",
                    borderRadius: 10, padding: 10
                  }}>
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggleMixProduct(product)}
                      disabled={!isSelected && (maxQuantity < 1 || priceMismatch)}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <strong>{product.productName}</strong>
                      <div style={{ fontSize: 12, color: "#64748b" }}>
                        Offre {mixTargetQuantity} paquets : {offerPrice.toLocaleString("fr-FR")} FC
                        {" · "}Prix spécial/paquet : {(offerPrice / Math.max(1, mixTargetQuantity)).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} FC
                        {" · "}Stock : {maxQuantity} paquet(s)
                        {priceMismatch ? " · Prix différent" : ""}
                      </div>
                    </div>
                    {isSelected && (
                      <input
                        type="number"
                        min="1"
                        max={maxQuantity}
                        value={mixQuantityDrafts[product.id] ?? String(mixSelection[product.id] ?? 1)}
                        onChange={(event) => setMixQuantityDrafts((current) => ({ ...current, [product.id]: event.target.value }))}
                        onBlur={() => {
                          const draft = mixQuantityDrafts[product.id];
                          updateMixQuantity(product.id, draft);
                          const productQuantity = products.find((item) => item.id === product.id);
                          const productOption = productQuantity && getMixSaleOption(productQuantity, "paquet", mixTargetQuantity);
                          const packageCountForStock = getPackageCountFromVariant(productOption);
                          const conversionForStock = packageCountForStock > 0 ? Number(productOption?.quantity || 0) / packageCountForStock : 0;
                          const alreadyUsed = ticket.filter((item) => item.productId === product.id).reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.variantQuantity || 1), 0);
                          const maxForStock = conversionForStock > 0 ? Math.floor(Math.max(0, Number(productQuantity?.stock || 0) - alreadyUsed) / conversionForStock) : 1;
                          const normalized = Math.min(maxForStock, Math.max(1, Math.floor(Number(draft) || 1)));
                          setMixQuantityDrafts((current) => ({ ...current, [product.id]: String(normalized) }));
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") event.currentTarget.blur();
                        }}
                        onClick={(event) => event.stopPropagation()}
                        style={{ width: 76, minWidth: 76, padding: 8, border: "1px solid #cbd5e1", borderRadius: 8, textAlign: "center" }}
                      />
                    )}
                  </div>
                );
              })}
              {mixProducts.length === 0 && (
                <p style={{ textAlign: "center", color: "#64748b", padding: 18 }}>
                  Aucun produit ne possède une variante correspondant à ce nombre de paquets.
                </p>
              )}
            </div>

            {mixNotice && (
              <p role="alert" style={{ background: "#fff7ed", color: "#9a3412", borderRadius: 8, padding: 10, fontSize: 13 }}>
                {mixNotice}
              </p>
            )}

            <div style={{ display: "flex", gap: 10, marginTop: 16 }}>
              <button type="button" onClick={() => setShowMixModal(false)} style={{ flex: 1, padding: 12, borderRadius: 9, border: "1px solid #cbd5e1", background: "#fff" }}>
                Annuler
              </button>
              <button type="button" onClick={confirmMixSale} disabled={Object.keys(mixSelection).length < 2 || Object.values(mixSelection).reduce((sum, quantity) => sum + Number(quantity || 0), 0) !== Number(mixTargetQuantity)} style={{ flex: 1, padding: 12, borderRadius: 9, border: 0, background: "#6d28d9", color: "#fff", fontWeight: 700, opacity: Object.keys(mixSelection).length < 2 || Object.values(mixSelection).reduce((sum, quantity) => sum + Number(quantity || 0), 0) !== Number(mixTargetQuantity) ? .5 : 1 }}>
                Ajouter au ticket ({Object.keys(mixSelection).length})
              </button>
            </div>
          </section>
        </div>
      )}

      {/* =================================
          MODAL VARIANTES
      ================================= */}

      {selectedProduct && (
        <div
          className={
            styles.modalOverlay
          }
          onClick={
            closeVariantModal
          }
        >
          <div
            className={
              styles.variantModal
            }
            onClick={(e) =>
              e.stopPropagation()
            }
          >

            {/* MODAL CHOIX VARIANTE */}

            {!selectedVariant && (
              <>
                <div
                  className={
                    styles.modalHeader
                  }
                >
                  <div>
                    <h2>
                      {
                        selectedProduct.productName
                      }
                    </h2>

                    <p>
                      Choisissez une
                      variante
                    </p>
                  </div>

                  <button
                    type="button"
                    className={
                      styles.closeButton
                    }
                    onClick={
                      closeVariantModal
                    }
                  >
                    ×
                  </button>
                </div>

                <div
                  className={
                    styles.variantList
                  }
                >
                  {getValidVariants(
                    selectedProduct
                  ).map(
                    (
                      variant,
                      index
                    ) => {
                      const price =
                        Number(
                          variant.price ||
                            0
                        );

                      const quantity =
                        Number(
                          variant.quantity ||
                            0
                        );

                      const stock =
                        Number(
                          selectedProduct.stock ||
                            0
                        );

                      const available =
                        stock >=
                        quantity;

                      return (
                        <button
                          type="button"
                          key={index}
                          className={
                            styles.variantModalButton
                          }
                          disabled={
                            !available
                          }
                          onClick={() =>
                            handleVariantClick(
                              selectedProduct,
                              variant
                            )
                          }
                        >
                          <div
                            className={
                              styles.variantModalInfo
                            }
                          >
                            <strong>
                              {
                                variant.type
                              }
                            </strong>

                            <span>
                              {
                                quantity
                              }{" "}
                              {
                                selectedProduct.stockUnit
                              }
                            </span>
                          </div>

                          <div
                            className={
                              styles.variantModalPrice
                            }
                          >
                            {price.toLocaleString(
                              "fr-FR"
                            )}{" "}
                            FC
                          </div>
                        </button>
                      );
                    }
                  )}
                </div>
              </>
            )}


            {/* MODAL QUANTITÉ VARIANTE */}

            {selectedVariant && (
              <>
                <div
                  className={
                    styles.modalHeader
                  }
                >
                  <div>
                    <h2>
                      {
                        selectedVariant.type
                      }
                    </h2>

                    <p>
                      {
                        selectedProduct.productName
                      }
                    </p>
                  </div>

                  <button
                    type="button"
                    className={
                      styles.closeButton
                    }
                    onClick={
                      closeVariantModal
                    }
                  >
                    ×
                  </button>
                </div>

                <div
                  className={
                    styles.variantQuantityContent
                  }
                >

                  <div
                    className={
                      styles.variantQuantityInfo
                    }
                  >
                    <span>
                      Prix unitaire
                    </span>

                    <strong>
                      {selectedVariantPrice.toLocaleString(
                        "fr-FR"
                      )}{" "}
                      FC
                    </strong>
                  </div>


                  <div
                    className={
                      styles.variantQuantityInfo
                    }
                  >
                    <span>
                      1{" "}
                      {
                        selectedVariant.type
                      }{" "}
                      =
                    </span>

                    <strong>
                      {
                        selectedVariantConversion
                      }{" "}
                      {
                        selectedProduct.stockUnit
                      }
                    </strong>
                  </div>


                  <div
                    className={
                      styles.variantStockInfo
                    }
                  >
                    Stock disponible :{" "}
                    <strong>
                      {
                        selectedProduct.stock
                      }{" "}
                      {
                        selectedProduct.stockUnit
                      }
                    </strong>
                  </div>


                  <div
                    className={
                      styles.variantQuantityLabel
                    }
                  >
                    Quantité à vendre
                  </div>


                  <div
                    className={
                      styles.variantQuantityControls
                    }
                  >
                    <button
                      type="button"
                      onClick={
                        decreaseVariantQuantity
                      }
                    >
                      −
                    </button>

                    <strong>
                      {
                        variantQuantity
                      }
                    </strong>

                    <button
                      type="button"
                      onClick={
                        increaseVariantQuantity
                      }
                      disabled={
                        variantQuantity >=
                        variantMaxQuantity
                      }
                    >
                      +
                    </button>
                  </div>


                  <div
                    className={
                      styles.variantQuantityLimit
                    }
                  >
                    Maximum :{" "}
                    {
                      variantMaxQuantity
                    }{" "}
                    {
                      selectedVariant.type
                    }
                    {variantMaxQuantity >
                    1
                      ? "s"
                      : ""}
                  </div>


                  <div
                    className={
                      styles.variantBaseStock
                    }
                  >
                    Cette vente consommera{" "}
                    <strong>
                      {
                        variantBaseQuantity
                      }{" "}
                      {
                        selectedProduct.stockUnit
                      }
                    </strong>{" "}
                    du stock.
                  </div>


                  <div
                    className={
                      styles.variantTotal
                    }
                  >
                    <span>
                      Total
                    </span>

                    <strong>
                      {variantTotal.toLocaleString(
                        "fr-FR"
                      )}{" "}
                      FC
                    </strong>
                  </div>


                  <div
                    className={
                      styles.variantActions
                    }
                  >
                    <button
                      type="button"
                      className={
                        styles.variantCancelButton
                      }
                      onClick={() => {
                        setSelectedVariant(
                          null
                        );
                        setVariantQuantity(
                          1
                        );
                      }}
                    >
                      Retour
                    </button>

                    <button
                      type="button"
                      className={
                        styles.variantAddButton
                      }
                      onClick={
                        confirmVariant
                      }
                    >
                      Ajouter au ticket
                    </button>
                  </div>

                </div>
              </>
            )}

          </div>
        </div>
      )}


      {/* =================================
          MODAL TICKET / PAIEMENT / REÇU
      ================================= */}

      {showTicket && (
        <div
          className={styles.modalOverlay}
          onClick={() => {
            if (!paying) setShowTicket(false);
          }}
        >
          <div
            className={styles.ticketModal}
            onClick={(e) => e.stopPropagation()}
          >
            {ticketStep === "ticket" && (
              <>
                <div className={styles.ticketModalHeader}>
                  <div>
                    <h2>Ticket</h2>
                    <span>
                      {totalItems} article{totalItems > 1 ? "s" : ""}
                    </span>
                  </div>

                  <button
                    type="button"
                    className={styles.closeButton}
                    onClick={() => setShowTicket(false)}
                  >
                    ×
                  </button>
                </div>

                <div className={styles.ticketItems}>
                  {ticket.length === 0 ? (
                    <div className={styles.emptyTicket}>
                      <div>🛒</div>
                      <p>Le ticket est vide</p>
                      <span>Cliquez sur un produit pour commencer</span>
                    </div>
                  ) : (
                    ticket.map((item, index) => {
                      const lineTotal =
                        Math.round(Number(item.price || 0) * Number(item.quantity || 0) * 100) / 100;
                      const baseQuantity = getBaseQuantity(item);

                      return (
                        <div
                          key={`${item.productId}-${item.variantType}-${item.mixGroupId || "normal"}-${index}`}
                          className={styles.ticketItem}
                        >
                          <div className={styles.ticketItemInfo}>
                            <strong>{item.name}</strong>
                            <span>{item.variantType}</span>
                            <small>
                              {baseQuantity} {item.stockUnit}
                            </small>
                          </div>

                          <div className={styles.ticketItemRight}>
                            <strong>
                              {lineTotal.toLocaleString("fr-FR")} FC
                            </strong>

                            <div className={styles.quantityControls}>
                              <button
                                type="button"
                                onClick={() => decreaseQuantity(index)}
                              >
                                −
                              </button>
                              <span>{item.quantity}</span>
                              <button
                                type="button"
                                onClick={() => increaseQuantity(index)}
                              >
                                +
                              </button>
                            </div>
                          </div>

                          <button
                            type="button"
                            className={styles.removeButton}
                            onClick={() => removeFromTicket(index)}
                          >
                            ×
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>

                <div className={styles.ticketFooter}>
                  {ticket.length > 0 && (
                    <button
                      type="button"
                      className={styles.clearButton}
                      onClick={clearTicket}
                    >
                      Vider le ticket
                    </button>
                  )}

                  <div className={styles.totalRow}>
                    <span>Total</span>
                    <strong className={styles.totalAmount}>
                      {total.toLocaleString("fr-FR")} FC
                    </strong>
                  </div>

                  <div className={styles.ticketMainActions}>
                    <button
                      type="button"
                      className={styles.saveTicketButton}
                      disabled={ticket.length === 0 || savingTicket}
                      onClick={savePendingTicket}
                    >
                      {savingTicket ? "ENREGISTREMENT..." : "ENREGISTRER"}
                    </button>

                    <button
                      type="button"
                      className={styles.payButton}
                      disabled={ticket.length === 0}
                      onClick={openPayment}
                    >
                      PAYER {total.toLocaleString("fr-FR")} FC
                    </button>
                  </div>
                </div>
              </>
            )}

            {ticketStep === "payment" && (
              <>
                <div className={styles.paymentStepHeader}>
                  <button
                    type="button"
                    className={styles.backPaymentButton}
                    onClick={() => setTicketStep("ticket")}
                  >
                    ←
                  </button>
                  <strong>Paiement</strong>
                  <span />
                </div>

                <div className={styles.paymentStepContent}>
                  <label style={{ display: "block", margin: "0 0 16px", padding: "0 2px" }}>
                    <span style={{ display: "block", marginBottom: 6, fontWeight: 600 }}>
                      Nom du client (facultatif pour espèces, obligatoire pour vente non encaissée)
                    </span>
                    <input
                      type="text"
                      value={ticketCustomerName}
                      onChange={(e) => setTicketCustomerName(e.target.value)}
                      placeholder="Saisir le nom du client"
                      style={{ width: "100%", boxSizing: "border-box", padding: "11px 12px", border: "1px solid #cbd5e1", borderRadius: 8, font: "inherit" }}
                    />
                  </label>

                  <div className={styles.paymentTotalBlock}>
                    <strong>{total.toLocaleString("fr-FR")} FC</strong>
                    <span>Montant total</span>
                  </div>

                  <label className={styles.cashReceivedField}>
                    <span>Montant encaissé</span>
                    <input
                      type="number"
                      min="0"
                      inputMode="numeric"
                      value={cashReceived}
                      onChange={(e) => setCashReceived(e.target.value)}
                      placeholder="Saisir le montant reçu"
                      autoFocus
                    />
                  </label>

                  <div className={styles.changePreview}>
                    <span>Monnaie à rendre</span>
                    <strong>
                      {Math.max(0, Number(cashReceived || 0) - total).toLocaleString("fr-FR")} FC
                    </strong>
                  </div>

                  <button
                    type="button"
                    className={styles.cashMethodButton}
                    disabled={
                      paying ||
                      !cashReceived ||
                      Number(cashReceived) < total
                    }
                    onClick={handlePayment}
                  >
                    <span className={styles.paymentMethodIcon}>💵</span>
                    <div>
                      <strong>{paying ? "PAIEMENT..." : "ESPÈCES"}</strong>
                      <small>Valider le paiement en espèces</small>
                    </div>
                  </button>

                  <button
                    type="button"
                    className={styles.cardMethodButton}
                    onClick={() => setShowCreditForm((value) => !value)}
                    disabled={paying}
                  >
                    <span className={styles.paymentMethodIcon}>📝</span>
                    <div>
                      <strong>VENTE NON ENCAISSÉE</strong>
                      <small>Enregistrer une dette client</small>
                    </div>
                  </button>

                  {showCreditForm && (
                    <div style={{ marginTop: 14, padding: 14, border: "1px solid #dbe3ef", borderRadius: 12, background: "#f8fafc" }}>
                      <strong>Informations du client</strong>
                      <p style={{ margin: "6px 0 10px", color: "#475569", fontSize: 13 }}>
                        La dette sera enregistrée au nom indiqué ci-dessus : {ticketCustomerName.trim() || "nom obligatoire"}.
                      </p>
                      <label style={{ display: "block", marginTop: 10 }}>
                        <span>Téléphone (facultatif)</span>
                        <input type="tel" value={creditCustomerPhone} onChange={(e) => setCreditCustomerPhone(e.target.value)} placeholder="Numéro de téléphone" />
                      </label>
                      <p style={{ margin: "10px 0", color: "#92400e", fontSize: 13 }}>Aucun paiement ne sera ajouté à la caisse. Le client pourra payer en une ou plusieurs fois depuis l'historique des ventes.</p>
                      <button type="button" className={styles.cashMethodButton} disabled={paying || !ticketCustomerName.trim()} onClick={handleCreditSale}>
                        <span className={styles.paymentMethodIcon}>✓</span>
                        <div><strong>{paying ? "ENREGISTREMENT..." : "CONFIRMER LA VENTE À CRÉDIT"}</strong></div>
                      </button>
                    </div>
                  )}

                  <button
                    type="button"
                    className={styles.cardMethodButton}
                    disabled
                  >
                    <span className={styles.paymentMethodIcon}>💳</span>
                    <div>
                      <strong>CARTE</strong>
                      <small>Bientôt disponible</small>
                    </div>
                  </button>
                </div>
              </>
            )}

            {ticketStep === "receipt" && lastSale && (
              <>
                <div className={styles.receiptHeader}>
                  <div className={styles.receiptSuccess}>✓</div>
                  <h2>{lastSale.paymentStatus === "unpaid" ? "Vente enregistrée" : "Paiement effectué"}</h2>
                  <p>{lastSale.paymentStatus === "unpaid" ? `Vente à crédit enregistrée pour ${lastSale.customerName}.` : "La vente a été enregistrée avec succès."}</p>
                </div>

                <div className={styles.receiptContent}>
                  <div className={styles.receiptAmounts}>
                    <div>
                      <span>Montant de la vente</span>
                      <strong>
                        {lastSale.total.toLocaleString("fr-FR")} FC
                      </strong>
                    </div>
                    <div>
                      <span>Montant encaissé</span>
                      <strong>
                        {lastSale.received.toLocaleString("fr-FR")} FC
                      </strong>
                    </div>
                    {lastSale.paymentStatus === "unpaid" && (
                      <div><span>Reste à payer</span><strong>{lastSale.remainingAmount.toLocaleString("fr-FR")} FC</strong></div>
                    )}
                    <div className={styles.changeAmountRow}>
                      <span>Monnaie à rendre</span>
                      <strong>
                        {lastSale.changeAmount.toLocaleString("fr-FR")} FC
                      </strong>
                    </div>
                  </div>

                  <button
                    type="button"
                    className={styles.printReceiptButton}
                    onClick={printReceipt}
                  >
                    Imprimer le reçu
                  </button>
                </div>

                <div className={styles.receiptFooter}>
                  <button
                    type="button"
                    className={styles.newSaleButton}
                    onClick={startNewSale}
                  >
                   NOUVELLE VENTE
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default POS;