
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { onAuthStateChanged, signOut } from "firebase/auth";
import { Capacitor } from "@capacitor/core";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
} from "firebase/firestore";
import { auth, db } from "../../firebase";
import "./posAccess.css";

const UNLOCK_REQUEST_KEY = "stockManagerPosUnlockRequest";
const IS_NATIVE = Capacitor.isNativePlatform();

const readDevice = () => {
  try {
    return JSON.parse(
      localStorage.getItem("stockManagerDeviceStore") || "null"
    );
  } catch {
    return null;
  }
};

const readJSON = (key, fallback = null) => {
  try {
    return JSON.parse(localStorage.getItem(key) || "null") ?? fallback;
  } catch {
    return fallback;
  }
};

export default function PosPin({ onUnlock, onLock }) {
  const navigate = useNavigate();

  const [device, setDevice] = useState(readDevice);
  const [unlockRequest] = useState(() =>
    readJSON(UNLOCK_REQUEST_KEY)
  );

  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [verified, setVerified] = useState(false);

  const [showLogout, setShowLogout] = useState(false);
  const [adminPin, setAdminPin] = useState("");
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [logoutError, setLogoutError] = useState("");

  // ==========================================
  // VÉRIFICATION DU TERMINAL
  // ==========================================

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      if (!user) {
        setVerified(false);
        navigate("/", { replace: true });
        return;
      }

      if (IS_NATIVE) {
        const savedDevice = readDevice();

        if (!savedDevice || user.uid !== savedDevice.adminUid) {
          setVerified(false);
          navigate("/", { replace: true });
          return;
        }

        setDevice(savedDevice);
        setVerified(true);
        return;
      }

      const currentSession = readJSON("storeSession");

      if (!currentSession?.storeId) {
        setVerified(false);
        navigate("/", { replace: true });
        return;
      }

      setDevice({
        storeId: currentSession.storeId,
        adminUid: user.uid,
        storeName: currentSession.storeName || "Mon magasin",
      });

      setVerified(true);
    });

    return () => unsubscribe();
  }, [navigate]);

  // ==========================================
  // CONSTRUIRE LA SESSION ADMINISTRATEUR
  // ==========================================

  const createAdminSession = async () => {
    const adminSnap = await getDoc(
      doc(db, "users", device.adminUid)
    );

    const admin = adminSnap.exists()
      ? adminSnap.data()
      : null;

    if (
      !admin ||
      admin.storeId !== device.storeId ||
      admin.status === "inactive"
    ) {
      throw new Error("Administrateur non autorisé.");
    }

    return {
      uid: device.adminUid,
      userId: device.adminUid,
      name: admin.name || "Administrateur",
      role: "admin",
      loginMode: "admin",
      storeId: device.storeId,
      storeName: device.storeName,
      permissions: {
        pos: true,
        sales: true,
        expenses: true,
        settings: true,
        "cash-history": true,
      },
    };
  };

  // ==========================================
  // ACTIVER UN NOUVEL UTILISATEUR
  // ==========================================

  const activateAccount = (account) => {
    localStorage.setItem(
      "storeSession",
      JSON.stringify(account)
    );

    // Supprimer uniquement les anciennes informations
    // de sélection : ne pas supprimer les sessions Firebase.
    localStorage.removeItem(UNLOCK_REQUEST_KEY);
    localStorage.removeItem("posActiveUser");
    localStorage.removeItem("posRequireSelection");
    localStorage.removeItem("stockManagerActiveCashier");

    setPin("");
    onUnlock?.();

    navigate("/pos", { replace: true });
  };

  // ==========================================
  // VÉRIFIER LE PIN
  // ==========================================

  const verify = async (code) => {
    if (!device || busy) return;

    setBusy(true);
    setError("");

    try {
      if (!navigator.onLine) {
        throw new Error(
          "Internet requis pour vérifier le PIN."
        );
      }

      // ==========================================
      // CAS 1 : DÉVERROUILLAGE D'UNE CAISSE
      // ==========================================

      if (unlockRequest) {
        if (
          unlockRequest.storeId !== device.storeId ||
          !unlockRequest.userId ||
          !unlockRequest.cashSessionId
        ) {
          throw new Error(
            "Demande de déverrouillage invalide."
          );
        }

        /*
         * IMPORTANT :
         * On ne compare plus l'utilisateur actuellement
         * enregistré dans storeSession avec le propriétaire
         * de la caisse verrouillée.
         *
         * Cela permet à un autre utilisateur autorisé
         * de reprendre le POS sans fermer l'ancienne caisse.
         */

        // Vérifier que l'ancienne caisse appartient bien
        // au magasin et à son propriétaire.
        const cashSnap = await getDoc(
          doc(db, "cashSessions", unlockRequest.cashSessionId)
        );

        if (!cashSnap.exists()) {
          throw new Error(
            "Cette session de caisse est introuvable."
          );
        }

        const cashData = cashSnap.data();

        if (
          cashData.storeId !== device.storeId ||
          cashData.userId !== unlockRequest.userId ||
          cashData.status !== "open"
        ) {
          throw new Error(
            "Cette caisse n'est plus ouverte ou ne correspond pas à sa session."
          );
        }

        // ==========================================
        // PRIORITÉ AU PIN ADMINISTRATEUR
        // ==========================================

        const settingsSnap = await getDoc(
          doc(db, "settings", device.storeId)
        );

        const expectedAdminPin = String(
          settingsSnap.data()?.adminPosCode ?? ""
        ).trim();

        if (
          expectedAdminPin &&
          expectedAdminPin === code
        ) {
          const adminAccount = await createAdminSession();

          activateAccount(adminAccount);
          return;
        }

        // ==========================================
        // RECHERCHER LE PROPRIÉTAIRE DU PIN
        // ==========================================

        // Recherche dans les deux champs utilisés
        // par les différentes versions de l'application.
        const [usersByCode, usersByPosPin] =
          await Promise.all([
            getDocs(
              query(
                collection(db, "users"),
                where("storeId", "==", device.storeId),
                where("code", "==", code)
              )
            ),

            getDocs(
              query(
                collection(db, "users"),
                where("storeId", "==", device.storeId),
                where("posPin", "==", code)
              )
            ),
          ]);

        // Fusionner sans compter deux fois le même compte.
        const matchedUsers = new Map();

        usersByCode.docs.forEach((item) => {
          matchedUsers.set(item.id, item);
        });

        usersByPosPin.docs.forEach((item) => {
          matchedUsers.set(item.id, item);
        });

        if (matchedUsers.size > 1) {
          throw new Error(
            "Ce code PIN est attribué à plusieurs utilisateurs. Demandez à l'administrateur de définir des codes uniques."
          );
        }

        const matchedUserDoc =
          [...matchedUsers.values()][0] || null;

        if (!matchedUserDoc) {
          throw new Error(
            "Code PIN incorrect ou utilisateur non autorisé."
          );
        }

        const matchedUser = matchedUserDoc.data();

        // ==========================================
        // VÉRIFIER LES DROITS DU NOUVEL UTILISATEUR
        // ==========================================

        if (
          matchedUser.storeId !== device.storeId ||
          matchedUser.status === "inactive" ||
          matchedUser.canAccessPOS === false ||
          !["admin", "cashier", "manager"].includes(
            matchedUser.role
          ) ||
          (
            matchedUser.role !== "admin" &&
            matchedUser.permissions?.pos !== true
          )
        ) {
          throw new Error(
            "Cet utilisateur n'est pas autorisé à utiliser le POS."
          );
        }

        // ==========================================
        // CHANGER D'IDENTITÉ POS
        // ==========================================

        const nextAccount = {
          uid: matchedUserDoc.id,
          userId: matchedUserDoc.id,
          name: matchedUser.name || "Employé",
          role: matchedUser.role,
          loginMode:
            matchedUser.role === "admin"
              ? "admin"
              : "employeeCode",
          storeId: device.storeId,
          storeName: device.storeName,
          permissions: matchedUser.permissions || {},
        };

        /*
         * On change uniquement l'identité active.
         *
         * L'ancienne caisse reste ouverte dans Firebase.
         * Le ticket précédent reste sauvegardé sous
         * l'identifiant de son propriétaire.
         */

        activateAccount(nextAccount);
        return;
      }

      // ==========================================
      // CAS 2 : CONNEXION INITIALE ANDROID
      // ==========================================

      if (!IS_NATIVE) {
        throw new Error(
          "Aucune demande de déverrouillage active. Retournez au POS."
        );
      }

      const settings = await getDoc(
        doc(db, "settings", device.storeId)
      );

      const adminCode = String(
        settings.data()?.adminPosCode ?? ""
      ).trim();

      let account = null;

      // Connexion administrateur.
      if (adminCode && adminCode === code) {
        account = await createAdminSession();
      } else {
        // Connexion employé.
        const users = await getDocs(
          query(
            collection(db, "users"),
            where("storeId", "==", device.storeId),
            where("code", "==", code)
          )
        );

        if (users.size !== 1) {
          throw new Error(
            "Code PIN incorrect ou attribué à plusieurs utilisateurs."
          );
        }

        const item = users.docs[0];
        const data = item.data();

        if (
          !["cashier", "manager"].includes(data.role) ||
          data.status === "inactive" ||
          data.canAccessPOS === false ||
          data.permissions?.pos !== true
        ) {
          throw new Error(
            "Cet utilisateur n'est pas autorisé à utiliser le POS."
          );
        }

        account = {
          uid: item.id,
          userId: item.id,
          name: data.name || "Employé",
          role: data.role,
          loginMode: "employeeCode",
          storeId: device.storeId,
          storeName: device.storeName,
          permissions: data.permissions || {},
        };
      }

      localStorage.setItem(
        "storeSession",
        JSON.stringify(account)
      );

      onUnlock?.();
      navigate("/pos", { replace: true });

    } catch (e) {
      console.error("Erreur vérification PIN :", e);
      setError(
        e?.message || "Impossible de vérifier ce code."
      );
      setPin("");
    } finally {
      setBusy(false);
    }
  };

  // ==========================================
  // CLAVIER NUMÉRIQUE
  // ==========================================

  const digit = (value) => {
    if (busy) return;

    if (value === "erase") {
      setPin((current) => current.slice(0, -1));
      setError("");
      return;
    }

    const next = (pin + value).slice(0, 4);

    setPin(next);
    setError("");

    if (next.length === 4) {
      verify(next);
    }
  };

  // ==========================================
  // DÉCONNECTER LE MAGASIN
  // ==========================================

  const disconnectDevice = async (event) => {
    event.preventDefault();

    if (logoutBusy || !device || !IS_NATIVE) return;

    setLogoutBusy(true);
    setLogoutError("");

    try {
      if (!navigator.onLine) {
        throw new Error(
          "Internet nécessaire pour déconnecter le magasin."
        );
      }

      const pending = readJSON(
        "stockManagerOfflineSales",
        []
      );

      if (!Array.isArray(pending)) {
        throw new Error(
          "Impossible de vérifier les ventes locales : données invalides."
        );
      }

      if (pending.length) {
        throw new Error(
          "Synchronisez les ventes en attente avant de quitter le magasin."
        );
      }

      const settings = await getDoc(
        doc(db, "settings", device.storeId)
      );

      const expected = String(
        settings.data()?.adminPosCode ?? ""
      ).trim();

      if (
        !/^\d{4}$/.test(adminPin) ||
        !expected ||
        adminPin !== expected
      ) {
        throw new Error(
          "Code administrateur incorrect."
        );
      }

      const active = readJSON(
        "stockManagerActiveCashier"
      );

      if (
        active?.storeId === device.storeId &&
        active?.cashSessionId
      ) {
        const cash = await getDoc(
          doc(db, "cashSessions", active.cashSessionId)
        );

        if (
          cash.exists() &&
          cash.data().storeId === device.storeId &&
          cash.data().status === "open"
        ) {
          throw new Error(
            "La caisse de ce terminal est ouverte. Clôturez-la avant de quitter le magasin."
          );
        }
      }

      if (
        !window.confirm(
          "Déconnecter ce magasin du terminal ? Une nouvelle connexion email et mot de passe sera nécessaire."
        )
      ) {
        return;
      }

      await signOut(auth);

      localStorage.removeItem("stockManagerDeviceStore");
      localStorage.removeItem("storeSession");
      localStorage.removeItem("stockManagerActiveCashier");
      localStorage.removeItem("posActiveUser");
      localStorage.removeItem("posRequireSelection");
      localStorage.removeItem(UNLOCK_REQUEST_KEY);

      onLock?.();
      navigate("/", { replace: true });

    } catch (e) {
      setLogoutError(
        e?.message || "Déconnexion impossible."
      );
    } finally {
      setLogoutBusy(false);
    }
  };

  // ==========================================
  // AFFICHAGE
  // ==========================================

  if (!verified) {
    return (
      <main className="sm-access">
        <p>Vérification de la connexion…</p>
      </main>
    );
  }

  return (
    <main className="sm-pin-screen">
      <section className="sm-pin-top">
        <div className="sm-logo">▦</div>

        <h1>
          STOCK MANAGER <span>POS</span>
        </h1>

        <p className="sm-store-name">
          {device?.storeName}
        </p>

        <p>
          {unlockRequest
            ? "Déverrouillez votre caisse"
            : "Saisissez votre code PIN"}
        </p>

        {unlockRequest && (
          <p>
            La caisse reste ouverte. Votre session est conservée.
          </p>
        )}

        <div
          className="sm-pin-dots"
          aria-label={`${pin.length} chiffres saisis`}
        >
          {[0, 1, 2, 3].map((index) => (
            <span
              key={index}
              className={index < pin.length ? "filled" : ""}
            />
          ))}
        </div>

        {error && (
          <p role="alert" className="sm-error">
            {error}
          </p>
        )}

        {busy && <p>Vérification…</p>}
      </section>

      <section
        className="sm-keypad"
        aria-label="Clavier numérique"
      >
        {[
          "1", "2", "3",
          "4", "5", "6",
          "7", "8", "9",
          "", "0", "erase",
        ].map((value, index) =>
          value ? (
            <button
              key={index}
              type="button"
              disabled={busy || showLogout}
              onClick={() => digit(value)}
            >
              {value === "erase" ? "Effacer" : value}
            </button>
          ) : (
            <div key={index} />
          )
        )}
      </section>

      {IS_NATIVE && (
        <button
          type="button"
          onClick={() => {
            setShowLogout(true);
            setAdminPin("");
            setLogoutError("");
          }}
          style={{
            margin: "20px auto",
            display: "block",
            padding: 12,
            border: "1px solid #94a3b8",
            borderRadius: 10,
            background: "transparent",
            color: "inherit",
          }}
        >
          Déconnecter le magasin (administrateur)
        </button>
      )}

      {IS_NATIVE && showLogout && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Déconnexion administrateur"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 9999,
            background: "#0009",
            display: "grid",
            placeItems: "center",
            padding: 16,
          }}
        >
          <form
            onSubmit={disconnectDevice}
            style={{
              background: "white",
              color: "#111827",
              width: "100%",
              maxWidth: 400,
              padding: 24,
              borderRadius: 16,
            }}
          >
            <h2>Quitter le magasin</h2>

            <p>
              Seul l'administrateur peut dissocier
              ce terminal du magasin.
            </p>

            <label>
              Code PIN administrateur

              <input
                type="password"
                inputMode="numeric"
                maxLength={4}
                autoComplete="off"
                required
                value={adminPin}
                onChange={(event) =>
                  setAdminPin(
                    event.target.value
                      .replace(/\D/g, "")
                      .slice(0, 4)
                  )
                }
                style={{
                  display: "block",
                  width: "100%",
                  padding: 12,
                  marginTop: 8,
                }}
              />
            </label>

            {logoutError && (
              <p
                role="alert"
                style={{ color: "#b91c1c" }}
              >
                {logoutError}
              </p>
            )}

            <div
              style={{
                display: "flex",
                gap: 10,
                marginTop: 18,
              }}
            >
              <button
                type="button"
                disabled={logoutBusy}
                onClick={() => setShowLogout(false)}
              >
                Annuler
              </button>

              <button
                type="submit"
                disabled={
                  logoutBusy || adminPin.length !== 4
                }
              >
                {logoutBusy
                  ? "Vérification…"
                  : "Déconnecter"}
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
}
