import { useEffect, useMemo, useState } from "react";

import { useNavigate } from "react-router-dom";
import { Capacitor } from "@capacitor/core";
import ReceiptPrinter from "../../plugins/receiptPrinter";

import {

  collection,

  doc,

  getDoc,

  getDocsFromServer,

  onSnapshot,

  query,

  runTransaction,

  serverTimestamp,

  where,

} from "firebase/firestore";



import { db } from "../../firebase";

import styles from "./salesHistory.module.css";



// Calcule le montant encaissé même si certains anciens documents ont des champs incohérents.
const getSaleReceivedAmount = (sale) => {
  const total = Math.max(0, Number(sale?.total || 0));
  const historyTotal = (Array.isArray(sale?.paymentHistory) ? sale.paymentHistory : [])
    .reduce((sum, payment) => sum + Math.max(0, Number(payment?.amount || 0)), 0);
  const receivedFields = [sale?.amountReceived, sale?.cashReceived]
    .filter((value) => value !== undefined && value !== null && Number.isFinite(Number(value)))
    .map(Number);
  let received = Math.max(historyTotal, ...receivedFields, 0);
  if (String(sale?.paymentStatus || '').toLowerCase() === 'paid') received = Math.max(received, total);
  return Math.min(total, Math.max(0, received));
};

const getSaleRemainingAmount = (sale) =>
  Math.max(0, Number(sale?.total || 0) - getSaleReceivedAmount(sale));

function SalesHistory() {

  const navigate = useNavigate();



  const [session, setSession] = useState(null);

  const [sales, setSales] = useState([]);
  const [offlineSales, setOfflineSales] = useState([]);
  const [localHistory, setLocalHistory] = useState([]);
  const OFFLINE_SALES_KEY = "stockManagerOfflineSales";
  const LOCAL_HISTORY_KEY = "stockManagerLocalSalesHistory";

  const [loading, setLoading] = useState(true);

  // Filtre de l'historique : aujourd'hui par défaut.
  const localDateInput = (date) => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  };
  const initialToday = localDateInput(new Date());
  const [dateFrom, setDateFrom] = useState(initialToday);
  const [dateTo, setDateTo] = useState(initialToday);
  const [datePreset, setDatePreset] = useState("today");

  const [selectedSale, setSelectedSale] = useState(null);
  const [printing, setPrinting] = useState(false);
  const [paymentAmount, setPaymentAmount] = useState("");
  const [savingPayment, setSavingPayment] = useState(false);

  // Outil temporaire de correction des anciennes ventes (administrateur/développeur).
  const [showSaleEditModal, setShowSaleEditModal] = useState(false);
  const [editingSale, setEditingSale] = useState(null);
  const [editItems, setEditItems] = useState([]);
  const [editProducts, setEditProducts] = useState([]);
  const [editCustomerName, setEditCustomerName] = useState("");
  const [editCustomerPhone, setEditCustomerPhone] = useState("");
  const [editReason, setEditReason] = useState("");
  const [editNewProductId, setEditNewProductId] = useState("");
  const [loadingEditProducts, setLoadingEditProducts] = useState(false);
  const [savingSaleEdit, setSavingSaleEdit] = useState(false);
  const [saleEditError, setSaleEditError] = useState("");



  const [showAdminCodeModal, setShowAdminCodeModal] = useState(false);

  const [adminCode, setAdminCode] = useState("");

  const [adminCodeError, setAdminCodeError] = useState("");

  const [saleToCancel, setSaleToCancel] = useState(null);

  const [cancellingSaleId, setCancellingSaleId] = useState(null);



  // ==============================

  // DATE FIRESTORE

  // ==============================



  const getDate = (timestamp) => {

    if (!timestamp) return null;



    if (typeof timestamp.toDate === "function") {

      return timestamp.toDate();

    }



    const date =

      timestamp instanceof Date

        ? timestamp

        : new Date(timestamp);



    return Number.isNaN(date.getTime()) ? null : date;

  };



  // ==============================

  // SESSION UTILISATEUR

  // ==============================



  useEffect(() => {

    try {

      const saved = localStorage.getItem("storeSession");



      if (saved) {

        setSession(JSON.parse(saved));

      } else {

        setLoading(false);

      }

    } catch (error) {

      console.error("Erreur session :", error);

      setLoading(false);

    }

  }, []);



  const storeId = session?.storeId || null;



  const userId =

    session?.uid ||

    session?.userId ||

    null;



  const userName =

    session?.userName ||

    session?.name ||

    session?.displayName ||

    "Utilisateur";



  const userRole =

    session?.role || "cashier";

  // Les libellés de rôle peuvent varier selon la session.
  // L'accès effectif reste confirmé par settings/{storeId}.adminUid.
  const isAdminRole = ["admin", "administrator", "administrateur", "owner", "superadmin", "super_admin"]
    .includes(String(userRole).trim().toLowerCase());



  // ==============================

  // RÉCUPÉRER LES VENTES

  // ==============================

  // ADMIN : toutes les ventes du magasin.

  // AUTRES : uniquement leurs propres ventes.

  // ==============================



  useEffect(() => {

    if (!storeId || !userId) {

      return;

    }



    setLoading(true);



    // Tous les employés autorisés consultent les ventes du magasin.
    const salesQuery = query(
      collection(db, "sales"),
      where("storeId", "==", storeId)
    );

    const unsubscribe = onSnapshot(

      salesQuery,

      (snapshot) => {

        const list = snapshot.docs.map((saleDoc) => ({
          ...saleDoc.data(),
          // L'identifiant Firestore prime sur un éventuel champ "id" enregistré.
          id: saleDoc.id,
        }));



        list.sort((a, b) => {

          const aTime =

            getDate(a.createdAt || a.paidAt)?.getTime() || 0;



          const bTime =

            getDate(b.createdAt || b.paidAt)?.getTime() || 0;



          return bTime - aTime;

        });



        setSales(list);

        setLoading(false);

      },

      (error) => {

        console.error("Erreur ventes :", error);

        setLoading(false);

      }

    );



    return () => unsubscribe();

  }, [storeId, userId]);



  // ==============================
  // VENTES LOCALES EN ATTENTE
  // ==============================
  useEffect(() => {
    const loadOfflineSales = () => {
      try {
        const saved = JSON.parse(
          localStorage.getItem(OFFLINE_SALES_KEY) || "[]"
        );
        setOfflineSales(Array.isArray(saved) ? saved : []);
        const history = JSON.parse(localStorage.getItem(LOCAL_HISTORY_KEY) || "[]");
        setLocalHistory(Array.isArray(history) ? history : []);
      } catch (error) {
        console.error("Erreur lecture ventes locales :", error);
        setOfflineSales([]);
        setLocalHistory([]);
      }
    };

    loadOfflineSales();
    window.addEventListener("storage", loadOfflineSales);
    window.addEventListener("online", loadOfflineSales);
    window.addEventListener("focus", loadOfflineSales);
    window.addEventListener("stockManagerSalesChanged", loadOfflineSales);
    return () => {
      window.removeEventListener("storage", loadOfflineSales);
      window.removeEventListener("online", loadOfflineSales);
      window.removeEventListener("focus", loadOfflineSales);
      window.removeEventListener("stockManagerSalesChanged", loadOfflineSales);
    };
  }, []);

  // Firebase + historique permanent local + ventes encore en attente.
  // Une même vente conserve son offlineSaleId après synchronisation.
  const allSales = useMemo(() => {
    const combined = new Map();
    const pendingIds = new Set(offlineSales.map((sale) => sale.offlineSaleId));
    for (const sale of [...localHistory, ...offlineSales]) {
      if (sale.storeId !== storeId) continue;
      // Les ventes locales restent limitées au magasin courant.
      const key = sale.offlineSaleId || sale.id;
      if (!key) continue;
      combined.set(key, {
        ...sale,
        id: key,
        isPendingLocal: pendingIds.has(key),
        status: pendingIds.has(key) ? "pending_sync" : sale.status,
      });
    }
    // Les documents serveur prévalent, notamment pour les annulations.
    for (const sale of sales) {
      const key = sale.offlineSaleId || sale.id;
      if (key) combined.set(key, { ...sale, isPendingLocal: false });
    }
    return Array.from(combined.values()).sort((a, b) => {
      const dateA = getDate(a.offlineCreatedAt || a.createdAt || a.paidAt);
      const dateB = getDate(b.offlineCreatedAt || b.createdAt || b.paidAt);
      return (dateB?.getTime() || 0) - (dateA?.getTime() || 0);
    });
  }, [sales, offlineSales, localHistory, storeId]);

  // ==============================

  // FORMATAGE

  // ==============================



  const formatMoney = (value) =>

    `${Number(value || 0).toLocaleString("fr-FR")} FC`;



  const formatDate = (timestamp) => {

    const date = getDate(timestamp);



    return date

      ? date.toLocaleDateString("fr-FR", {

          day: "2-digit",

          month: "2-digit",

          year: "numeric",

        })

      : "--";

  };



  const formatTime = (timestamp) => {

    const date = getDate(timestamp);



    return date

      ? date.toLocaleTimeString("fr-FR", {

          hour: "2-digit",

          minute: "2-digit",

        })

      : "--:--";

  };



  // ==============================
  // FILTRER LES VENTES PAR PÉRIODE
  // ==============================

  const setQuickDateRange = (preset) => {
    const today = new Date();
    const end = localDateInput(today);
    const startDate = new Date(today.getFullYear(), today.getMonth(), today.getDate());

    if (preset === "yesterday") {
      startDate.setDate(startDate.getDate() - 1);
      const yesterday = localDateInput(startDate);
      setDateFrom(yesterday);
      setDateTo(yesterday);
    } else if (preset === "last7") {
      startDate.setDate(startDate.getDate() - 6);
      setDateFrom(localDateInput(startDate));
      setDateTo(end);
    } else {
      setDateFrom(end);
      setDateTo(end);
    }
    setDatePreset(preset);
  };

  const isInSelectedRange = (timestamp) => {
    const date = getDate(timestamp);
    if (!date || !dateFrom || !dateTo) return false;
    const from = new Date(`${dateFrom}T00:00:00`);
    const to = new Date(`${dateTo}T23:59:59.999`);
    return date >= from && date <= to;
  };

  const periodSales = useMemo(() => {
    if (!dateFrom || !dateTo || dateFrom > dateTo) return [];
    return allSales.filter((sale) =>
      isInSelectedRange(sale.offlineCreatedAt || sale.createdAt || sale.paidAt)
    );
  }, [allSales, dateFrom, dateTo]);

  const activeSales = periodSales.filter((sale) => sale.status !== "cancelled");
  const cancelledSales = periodSales.filter((sale) => sale.status === "cancelled");
  const totalToday = activeSales.reduce((sum, sale) => sum + Number(sale.total || 0), 0);

  // Encaissements reçus pendant la période choisie, y compris les anciennes dettes.
  const collectedToday = allSales.reduce((sum, sale) => {
    if (sale.status === "cancelled") return sum;
    if (Array.isArray(sale.paymentHistory) && sale.paymentHistory.length > 0) {
      return sum + sale.paymentHistory.reduce((paymentSum, payment) =>
        paymentSum + (isInSelectedRange(payment.paidAt) ? Number(payment.amount || 0) : 0), 0
      );
    }
    return sum + (isInSelectedRange(sale.offlineCreatedAt || sale.createdAt || sale.paidAt)
      ? Number(sale.amountReceived ?? sale.cashReceived ?? sale.total ?? 0)
      : 0);
  }, 0);

  // Dettes encore ouvertes, y compris les ventes des jours précédents.
  // Cela permet d'enregistrer un paiement lorsque le client revient plus tard.
  const outstandingSales = useMemo(() => {
    return allSales.filter((sale) => {
      if (sale.status === "cancelled" || sale.isPendingLocal) return false;
      const remaining = getSaleRemainingAmount(sale);
      return remaining > 0 && ["unpaid", "partial"].includes(String(sale.paymentStatus || "").toLowerCase());
    });
  }, [allSales]);

  // Récupérer la caisse ouverte réellement utilisée par le POS sur cet appareil.
  const getActiveCashSessionForPayment = async () => {
    let activeCashier = null;
    try {
      activeCashier = JSON.parse(localStorage.getItem("stockManagerActiveCashier") || "null");
    } catch (error) {
      console.warn("Session de caisse locale illisible :", error);
    }

    if (activeCashier?.storeId === storeId && activeCashier?.cashSessionId) {
      const cashRef = doc(db, "cashSessions", activeCashier.cashSessionId);
      const cashSnapshot = await getDoc(cashRef);
      if (cashSnapshot.exists()) {
        const cashData = cashSnapshot.data();
        if (cashData.status === "open" && cashData.storeId === storeId &&
            cashData.userId === activeCashier.userId) {
          return { id: cashSnapshot.id, ref: cashRef, data: cashData };
        }
      }
    }

    if (!userId) throw new Error("NO_OPEN_CASH");
    const openCashSnapshot = await getDocsFromServer(query(
      collection(db, "cashSessions"),
      where("storeId", "==", storeId),
      where("userId", "==", userId),
      where("status", "==", "open")
    ));
    if (openCashSnapshot.empty) throw new Error("NO_OPEN_CASH");
    const cashDoc = openCashSnapshot.docs[0];
    return { id: cashDoc.id, ref: cashDoc.ref, data: cashDoc.data() };
  };

  // Enregistrer un paiement total ou partiel sur une vente à crédit.
  const recordCustomerPayment = async () => {
    if (!selectedSale || savingPayment) return;
    if (!navigator.onLine) {
      alert("Une connexion Internet est nécessaire pour enregistrer un paiement client.");
      return;
    }
    const amount = Number(paymentAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      alert("Saisissez un montant valide.");
      return;
    }
    setSavingPayment(true);
    try {
      const activeCash = await getActiveCashSessionForPayment();
      const saleRef = doc(db, "sales", selectedSale.id);

      await runTransaction(db, async (transaction) => {
        const saleSnapshot = await transaction.get(saleRef);
        const cashSnapshot = await transaction.get(activeCash.ref);
        if (!saleSnapshot.exists()) throw new Error("SALE_NOT_FOUND");
        if (!cashSnapshot.exists() || cashSnapshot.data().status !== "open" ||
            cashSnapshot.data().storeId !== storeId) throw new Error("NO_OPEN_CASH");

        const current = saleSnapshot.data();
        if (current.storeId !== storeId) throw new Error("INVALID_STORE");
        if (current.status === "cancelled") throw new Error("SALE_CANCELLED");

        const total = Math.max(0, Number(current.total || 0));
        const history = Array.isArray(current.paymentHistory) ? current.paymentHistory : [];
        const historyTotal = history.reduce((sum, payment) => sum + Math.max(0, Number(payment.amount || 0)), 0);
        const fieldReceived = Math.max(0, Number(current.amountReceived ?? 0), Number(current.cashReceived ?? 0));
        let alreadyReceived = Math.min(total, Math.max(fieldReceived, historyTotal));
        if (String(current.paymentStatus || "").toLowerCase() === "paid") alreadyReceived = total;
        const remaining = Math.max(0, total - alreadyReceived);
        if (remaining <= 0) throw new Error("ALREADY_PAID");
        if (amount > remaining) throw new Error("PAYMENT_TOO_HIGH");

        const nextReceived = alreadyReceived + amount;
        const nextRemaining = Math.max(0, total - nextReceived);
        const cashData = cashSnapshot.data();

        transaction.update(saleRef, {
          amountReceived: nextReceived,
          remainingAmount: nextRemaining,
          paymentStatus: nextRemaining === 0 ? "paid" : "partial",
          paymentMethod: current.paymentMethod === "credit" ? "cash" : (current.paymentMethod || "cash"),
          paymentHistory: [...history, {
            amount,
            method: "cash",
            paidAt: new Date().toISOString(),
            userId: activeCash.data.userId || userId,
            userName: activeCash.data.userName || userName,
            cashSessionId: activeCash.id,
          }],
          lastPaymentAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        transaction.update(activeCash.ref, {
          totalSales: Number(cashData.totalSales || 0) + amount,
          updatedAt: serverTimestamp(),
        });
      });

      setSelectedSale((current) => current ? {
        ...current,
        amountReceived: getSaleReceivedAmount({ ...current, amountReceived: getSaleReceivedAmount(current) + amount }),
        remainingAmount: Math.max(0, Number(current.total || 0) - getSaleReceivedAmount(current) - amount),
        paymentStatus: Number(current.total || 0) - getSaleReceivedAmount(current) - amount <= 0 ? "paid" : "partial",
      } : current);
      setPaymentAmount("");
      alert("Paiement client enregistré avec succès.");
    } catch (error) {
      console.error("Erreur enregistrement paiement client :", error);
      const messages = {
        SALE_NOT_FOUND: "Cette vente est introuvable.",
        INVALID_STORE: "Cette vente n'appartient pas à votre magasin.",
        SALE_CANCELLED: "Impossible d'encaisser une vente annulée.",
        PAYMENT_TOO_HIGH: "Le montant dépasse le reste à payer.",
        NO_OPEN_CASH: "La caisse active est introuvable ou n'est plus ouverte. Vérifiez la caisse POS.",
        ALREADY_PAID: "Cette vente est déjà entièrement réglée. Actualisez l'historique.",
      };
      alert(messages[error.message] || `Impossible d'enregistrer le paiement. ${error.code ? `[${error.code}] ` : ""}${error.message || "Erreur inconnue"}`);
    } finally {
      setSavingPayment(false);
    }
  };

  // ==============================
  // OUTIL TEMPORAIRE DE CORRECTION DES VENTES
  // Réservé au rôle administrateur. Les paiements existants ne sont jamais supprimés.
  // ==============================
  const getProductBaseItem = (product, variant = null) => {
    const variantQuantity = Math.max(1, Number(variant?.quantity || 1));
    const basePurchasePrice = Number(product.purchasePrice || 0);
    return {
      productId: product.id,
      name: product.productName || product.name || "Produit",
      categoryName: product.categoryName || product.category || "Non classé",
      variantType: variant?.type || product.stockUnit || "Unité",
      quantity: 1,
      price: Number(variant?.price ?? product.sellingPrice ?? product.price ?? 0),
      sellingPrice: Number(variant?.price ?? product.sellingPrice ?? product.price ?? 0),
      variantQuantity,
      stockUnit: product.stockUnit || "",
      basePurchasePrice,
      purchasePrice: basePurchasePrice * variantQuantity,
      baseQuantity: variantQuantity,
      lineTotal: Number(variant?.price ?? product.sellingPrice ?? product.price ?? 0),
      linePurchaseCost: basePurchasePrice * variantQuantity,
      profit: Number(variant?.price ?? product.sellingPrice ?? product.price ?? 0) - basePurchasePrice * variantQuantity,
      mixGroupId: null,
      mixFormat: null,
      mixPricingModel: null,
      mixOfferPrice: null,
      mixPackageCount: null,
      mixOfferVariantType: null,
    };
  };

  const openSaleEditor = async (sale) => {
    if (!isAdminRole) {
      alert("Cette correction est réservée aux administrateurs du magasin.");
      return;
    }
    if (!sale || sale.status === "cancelled" || sale.isPendingLocal || !sales.some((item) => item.id === sale.id)) {
      alert("Seules les ventes actives déjà enregistrées dans Firebase peuvent être corrigées.");
      return;
    }
    if (!navigator.onLine) {
      alert("Une connexion Internet est nécessaire pour corriger une ancienne vente.");
      return;
    }

    setLoadingEditProducts(true);
    setSaleEditError("");
    try {
      const productsSnapshot = await getDocsFromServer(query(
        collection(db, "products"),
        where("storeId", "==", storeId)
      ));
      const products = productsSnapshot.docs.map((productDoc) => ({ id: productDoc.id, ...productDoc.data() }));
      setEditProducts(products);
      setEditNewProductId("");
      setEditingSale(sale);
      setEditItems((Array.isArray(sale.items) ? sale.items : []).map((item) => {
        const quantity = Number(item.quantity || 0);
        const variantQuantity = Number(item.variantQuantity || 1);
        const price = Number(item.sellingPrice ?? item.price ?? 0);
        const basePurchasePrice = Number(item.basePurchasePrice ?? (Number(item.purchasePrice || 0) / variantQuantity));
        return {
          ...item,
          quantity,
          price,
          sellingPrice: price,
          variantQuantity,
          baseQuantity: Number(item.baseQuantity ?? quantity * variantQuantity),
          basePurchasePrice,
          purchasePrice: Number(item.purchasePrice ?? basePurchasePrice * variantQuantity),
        };
      }));
      setEditCustomerName(sale.customerName || "");
      setEditCustomerPhone(sale.customerPhone || "");
      setEditReason("");
      setShowSaleEditModal(true);
    } catch (error) {
      console.error("Ouverture correction vente impossible :", error);
      alert("Impossible de charger les produits nécessaires à la correction. Vérifiez votre connexion Internet et réessayez.");
    } finally {
      setLoadingEditProducts(false);
    }
  };

  const updateEditItem = (index, changes) => {
    setEditItems((current) => current.map((item, itemIndex) => {
      if (itemIndex !== index) return item;
      const next = { ...item, ...changes };
      const quantity = Number(next.quantity || 0);
      const price = Number(next.price || 0);
      const variantQuantity = Number(next.variantQuantity || 1);
      const purchasePrice = Number(next.purchasePrice ?? Number(next.basePurchasePrice || 0) * variantQuantity);
      return {
        ...next,
        quantity,
        price,
        sellingPrice: price,
        variantQuantity,
        baseQuantity: quantity * variantQuantity,
        purchasePrice,
        lineTotal: quantity * price,
        linePurchaseCost: quantity * purchasePrice,
        profit: quantity * (price - purchasePrice),
        // Une correction manuelle rompt le rattachement à une ancienne offre groupée.
        mixGroupId: null,
        mixFormat: null,
        mixPricingModel: null,
        mixOfferPrice: null,
        mixPackageCount: null,
        mixOfferVariantType: null,
      };
    }));
  };

  const changeEditItemProduct = (index, productId) => {
    const product = editProducts.find((item) => item.id === productId);
    if (!product) return;
    const variants = Array.isArray(product.variants) ? product.variants : [];
    const variant = variants[0] || null;
    updateEditItem(index, getProductBaseItem(product, variant));
  };

  const changeEditItemVariant = (index, variantType) => {
    const current = editItems[index];
    const product = editProducts.find((item) => item.id === current?.productId);
    if (!product) return;
    const variant = (Array.isArray(product.variants) ? product.variants : []).find((item) => item.type === variantType);
    if (variant) updateEditItem(index, getProductBaseItem(product, variant));
  };

  const addEditItem = () => {
    const product = editProducts.find((item) => item.id === editNewProductId);
    if (!product) return;
    const variant = (Array.isArray(product.variants) ? product.variants : [])[0] || null;
    setEditItems((current) => [...current, getProductBaseItem(product, variant)]);
  };

  const saveSaleCorrection = async () => {
    if (!editingSale || savingSaleEdit) return;
    if (!isAdminRole) {
      setSaleEditError("Accès réservé à l'administrateur.");
      return;
    }
    if (!editReason.trim()) {
      setSaleEditError("Indiquez le motif de cette correction.");
      return;
    }
    if (!editItems.length) {
      setSaleEditError("Une vente doit contenir au moins un article.");
      return;
    }
    if (editItems.some((item) => !item.productId || !Number.isFinite(Number(item.quantity)) || Number(item.quantity) <= 0 || !Number.isFinite(Number(item.price)) || Number(item.price) < 0 || Number(item.variantQuantity || 1) <= 0)) {
      setSaleEditError("Vérifiez les produits, quantités et prix. Les quantités doivent être supérieures à zéro.");
      return;
    }
    if (!navigator.onLine) {
      setSaleEditError("Connexion Internet requise pour enregistrer la correction.");
      return;
    }

    const normalizedItems = editItems.map((item) => {
      const quantity = Number(item.quantity);
      const price = Number(item.price);
      const variantQuantity = Number(item.variantQuantity || 1);
      const purchasePrice = Number(item.purchasePrice ?? Number(item.basePurchasePrice || 0) * variantQuantity);
      const lineTotal = Math.round(price * quantity * 100) / 100;
      const linePurchaseCost = Math.round(purchasePrice * quantity * 100) / 100;
      return {
        ...item,
        quantity,
        price,
        sellingPrice: price,
        variantQuantity,
        baseQuantity: quantity * variantQuantity,
        purchasePrice,
        lineTotal,
        linePurchaseCost,
        profit: lineTotal - linePurchaseCost,
      };
    });
    const newTotal = Math.round(normalizedItems.reduce((sum, item) => sum + item.lineTotal, 0) * 100) / 100;
    const newTotalPurchaseCost = Math.round(normalizedItems.reduce((sum, item) => sum + item.linePurchaseCost, 0) * 100) / 100;
    const newTotalItems = normalizedItems.reduce((sum, item) => sum + item.quantity, 0);

    setSavingSaleEdit(true);
    setSaleEditError("");
    let savedCorrection = null;
    try {
      const saleRef = doc(db, "sales", editingSale.id);
      await runTransaction(db, async (transaction) => {
        const saleSnapshot = await transaction.get(saleRef);
        if (!saleSnapshot.exists()) throw new Error("SALE_NOT_FOUND");
        const currentSale = saleSnapshot.data();
        if (currentSale.storeId !== storeId) throw new Error("INVALID_STORE");
        if (currentSale.status === "cancelled") throw new Error("SALE_CANCELLED");
        const received = getSaleReceivedAmount(currentSale);
        if (newTotal < received) throw new Error("TOTAL_BELOW_RECEIVED");

        const oldItems = Array.isArray(currentSale.items) ? currentSale.items : [];
        const stockDeltas = {};
        oldItems.forEach((item) => {
          if (!item.productId) throw new Error("OLD_PRODUCT_ID_MISSING");
          const oldBaseQuantity = Number(item.baseQuantity ?? Number(item.quantity || 0) * Number(item.variantQuantity || 1));
          stockDeltas[item.productId] = Number(stockDeltas[item.productId] || 0) + oldBaseQuantity;
        });
        normalizedItems.forEach((item) => {
          if (!item.productId) throw new Error("NEW_PRODUCT_ID_MISSING");
          stockDeltas[item.productId] = Number(stockDeltas[item.productId] || 0) - Number(item.baseQuantity || 0);
        });

        const productReads = [];
        for (const [productId, stockDelta] of Object.entries(stockDeltas)) {
          if (Math.abs(stockDelta) < 0.000001) continue;
          const productRef = doc(db, "products", productId);
          const productSnapshot = await transaction.get(productRef);
          if (!productSnapshot.exists()) throw new Error("PRODUCT_NOT_FOUND");
          const productData = productSnapshot.data();
          if (productData.storeId && productData.storeId !== storeId) throw new Error("INVALID_PRODUCT_STORE");
          const nextStock = Number(productData.stock || 0) + stockDelta;
          if (nextStock < 0) throw new Error("INSUFFICIENT_STOCK");
          productReads.push({ productRef, nextStock });
        }

        const correction = {
          correctedAt: new Date().toISOString(),
          correctedBy: userId,
          correctedByName: userName,
          correctedByRole: userRole,
          reason: editReason.trim(),
          before: {
            customerName: currentSale.customerName || "",
            customerPhone: currentSale.customerPhone || "",
            items: oldItems,
            total: Number(currentSale.total || 0),
          },
          after: {
            customerName: editCustomerName.trim(),
            customerPhone: editCustomerPhone.trim(),
            items: normalizedItems,
            total: newTotal,
          },
        };
        savedCorrection = correction;

        // Toutes les lectures Firestore sont terminées avant les écritures.
        productReads.forEach(({ productRef, nextStock }) => {
          transaction.update(productRef, { stock: nextStock, updatedAt: serverTimestamp() });
        });
        const nextRemaining = Math.max(0, newTotal - received);
        transaction.update(saleRef, {
          items: normalizedItems,
          total: newTotal,
          totalItems: newTotalItems,
          totalPurchaseCost: newTotalPurchaseCost,
          profit: newTotal - newTotalPurchaseCost,
          customerName: editCustomerName.trim(),
          customerPhone: editCustomerPhone.trim(),
          amountReceived: received,
          remainingAmount: nextRemaining,
          paymentStatus: nextRemaining === 0 ? "paid" : received > 0 ? "partial" : "unpaid",
          correctionHistory: [...(Array.isArray(currentSale.correctionHistory) ? currentSale.correctionHistory : []), correction],
          updatedAt: serverTimestamp(),
        });
      });

      setSelectedSale((current) => current?.id === editingSale.id ? {
        ...current,
        items: normalizedItems,
        total: newTotal,
        totalItems: newTotalItems,
        totalPurchaseCost: newTotalPurchaseCost,
        profit: newTotal - newTotalPurchaseCost,
        customerName: editCustomerName.trim(),
        customerPhone: editCustomerPhone.trim(),
        amountReceived: getSaleReceivedAmount(current),
        remainingAmount: Math.max(0, newTotal - getSaleReceivedAmount(current)),
        paymentStatus: newTotal <= getSaleReceivedAmount(current) ? "paid" : getSaleReceivedAmount(current) > 0 ? "partial" : "unpaid",
        correctionHistory: [...(Array.isArray(current.correctionHistory) ? current.correctionHistory : []), ...(savedCorrection ? [savedCorrection] : [])],
      } : current);
      setShowSaleEditModal(false);
      setEditingSale(null);
      setEditReason("");
      alert("La vente a été corrigée. Les paiements existants ont été conservés et le stock a été ajusté.");
    } catch (error) {
      console.error("Erreur correction ancienne vente :", error);
      const messages = {
        SALE_NOT_FOUND: "Vente introuvable.",
        INVALID_STORE: "Cette vente n'appartient pas à ce magasin.",
        SALE_CANCELLED: "Une vente annulée ne peut pas être corrigée.",
        TOTAL_BELOW_RECEIVED: "Le nouveau total ne peut pas être inférieur au montant déjà encaissé. Les paiements sont protégés.",
        OLD_PRODUCT_ID_MISSING: "Un ancien article n'a pas d'identifiant produit. Correction bloquée pour protéger le stock.",
        NEW_PRODUCT_ID_MISSING: "Un article corrigé n'a pas d'identifiant produit.",
        PRODUCT_NOT_FOUND: "Un produit de cette vente n'existe plus dans le stock.",
        INVALID_PRODUCT_STORE: "Un produit appartient à un autre magasin.",
        INSUFFICIENT_STOCK: "Stock insuffisant pour appliquer cette correction.",
      };
      setSaleEditError(messages[error.message] || `Échec de la correction : ${error.message || "erreur inconnue"}`);
    } finally {
      setSavingSaleEdit(false);
    }
  };

  // Réimpression à partir de la vente sélectionnée, jamais du ticket courant.
  const reprintSale = async (sale) => {
    if (!sale || printing) return;
    setPrinting(true);
    const clean = (value) => String(value ?? "")
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[^\x20-\x7E]/g, "?");
    const money = (value) => `${Math.round(Number(value || 0)).toLocaleString("en-US").replace(/,/g, " ")} FC`;
    const date = getDate(sale.offlineCreatedAt || sale.createdAt || sale.paidAt);
    const lines = [
      "STOCK MANAGER", "COPIE DU TICKET", "--------------------------------",
      `Vente: ${clean(sale.saleNumber || sale.id || "-")}`,
      `Date: ${date ? clean(date.toLocaleString("fr-FR")) : "-"}`,
      `Caissier: ${clean(sale.userName || "Utilisateur")}`,
      "--------------------------------",
    ];
    for (const item of sale.items || []) {
      lines.push(clean(`${item.name || "Produit"}${item.variantType ? ` (${item.variantType})` : ""}`));
      lines.push(clean(`${Number(item.quantity || 0)} x ${money(item.price)} = ${money(Number(item.quantity || 0) * Number(item.price || 0))}`));
    }
    lines.push("--------------------------------", `TOTAL: ${money(sale.total)}`);
    if (sale.customerName) lines.push(`Client: ${clean(sale.customerName)}`);
    const received = sale.amountReceived ?? sale.cashReceived ?? sale.received;
    const remaining = sale.remainingAmount ?? Math.max(0, Number(sale.total || 0) - Number(received || 0));
    const change = sale.change ?? sale.changeAmount;
    if (received != null) lines.push(`Encaisse: ${money(received)}`);
    if (remaining > 0) lines.push(`Reste a payer: ${money(remaining)}`);
    if (change != null) lines.push(`Monnaie: ${money(change)}`);
    if (["cancelled", "canceled", "annulled"].includes(sale.status)) lines.push("*** VENTE ANNULEE ***");
    if (sale.isPendingLocal) lines.push("*** EN ATTENTE DE SYNCHRO ***");
    lines.push("--------------------------------", "Merci pour votre achat !", "", "", "");
    try {
      if (Capacitor.isNativePlatform()) {
        const address = localStorage.getItem(`stockManagerBluetoothPrinter:${storeId}`);
        if (!address) throw new Error("Aucune imprimante Bluetooth configurée. Configurez-la depuis le menu POS.");
        await ReceiptPrinter.printBluetoothReceipt({ address, text: lines.join("\n") });
      } else {
        const popup = window.open("", "_blank", "width=420,height=650");
        if (!popup) throw new Error("Autorisez les fenêtres contextuelles pour imprimer le ticket.");
        const escaped = lines.join("\n").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
        popup.document.write(`<!doctype html><html><head><meta charset="UTF-8"><title>Ticket ${String(sale.saleNumber || sale.id || "")}</title><style>@page{size:58mm auto;margin:2mm}body{font:11px monospace;white-space:pre-wrap;width:54mm;margin:0}</style></head><body>${escaped}</body></html>`);
        popup.document.close();
        popup.focus();
        popup.print();
      }
    } catch (error) {
      console.error("Réimpression impossible :", error);
      alert(error?.message || "Impossible de réimprimer le ticket.");
    } finally {
      setPrinting(false);
    }
  };

  // ==============================

  // FERMER LA MODAL DU CODE

  // ==============================



  const closeAdminCodeModal = () => {

    if (cancellingSaleId) return;



    setShowAdminCodeModal(false);

    setSaleToCancel(null);

    setAdminCode("");

    setAdminCodeError("");

  };



  // ==============================

  // DEMANDER ANNULATION

  // ==============================



  const requestCancellation = (sale) => {

    if (!sale || sale.status === "cancelled") {

      return;

    }



    if (userRole === "admin") {

      const confirmation = window.confirm(

        `Annuler cette vente de ${formatMoney(sale.total)} ?`

      );



      if (confirmation) {

        cancelSale(sale, {

          authorizedBy: userId,

          authorizedByName: userName,

          authorizationType: "admin-session",

        });

      }



      return;

    }



    setSaleToCancel(sale);

    setAdminCode("");

    setAdminCodeError("");

    setShowAdminCodeModal(true);

  };



  // ==============================

  // VÉRIFIER LE CODE ADMIN

  // ==============================

  // Le code utilisé est adminPosCode dans

  // settings/{storeId}.

  // ==============================



  const confirmCancellationWithAdminCode = async (event) => {

    event.preventDefault();



    if (!saleToCancel || !storeId) {

      return;

    }



    const enteredCode = adminCode.trim();



    if (!enteredCode) {

      setAdminCodeError(

        "Veuillez entrer le code administrateur."

      );

      return;

    }



    try {

      setAdminCodeError("");



      const settingsRef = doc(db, "settings", storeId);

      const settingsSnapshot = await getDoc(settingsRef);



      if (!settingsSnapshot.exists()) {

        setAdminCodeError(

          "Les paramètres du magasin sont introuvables."

        );

        return;

      }



      const storeSettings = settingsSnapshot.data();



      const savedAdminCode = String(

        storeSettings.adminPosCode || ""

      ).trim();



      if (!savedAdminCode) {

        setAdminCodeError(

          "Aucun code administrateur n'est configuré dans les paramètres."

        );

        return;

      }



      if (enteredCode !== savedAdminCode) {

        setAdminCodeError("Code administrateur incorrect.");

        return;

      }



      await cancelSale(saleToCancel, {

        authorizedBy: storeSettings.adminUid || null,

        authorizedByName:

          storeSettings.adminName || "Administrateur",

        authorizationType: "admin-code",

      });



      setShowAdminCodeModal(false);

      setSaleToCancel(null);

      setAdminCode("");

      setAdminCodeError("");

    } catch (error) {

      console.error(

        "Erreur vérification code administrateur :",

        error

      );



      setAdminCodeError(

        "Impossible de vérifier le code administrateur."

      );

    }

  };



  // ==============================

  // ANNULER LA VENTE

  // ==============================

  // IMPORTANT FIRESTORE :

  // toutes les lectures transaction.get() sont

  // exécutées AVANT toutes les écritures.

  // ==============================



  const cancelSale = async (sale, authorization) => {

    if (!sale || sale.status === "cancelled") {

      return;

    }



    try {

      setCancellingSaleId(sale.id);



      await runTransaction(db, async (transaction) => {

        const saleRef = doc(db, "sales", sale.id);



        // ==========================================

        // PHASE 1 : TOUTES LES LECTURES

        // ==========================================



        const saleSnapshot = await transaction.get(saleRef);



        if (!saleSnapshot.exists()) {

          throw new Error("SALE_NOT_FOUND");

        }



        const currentSale = saleSnapshot.data();



        if (currentSale.storeId !== storeId) {

          throw new Error("INVALID_STORE");

        }



        if (currentSale.status === "cancelled") {

          throw new Error("ALREADY_CANCELLED");

        }



        const stockToRestore = {};



        if (Array.isArray(currentSale.items)) {

          currentSale.items.forEach((item) => {

            const productId = item.productId;



            if (!productId) return;



            const baseQuantity = Number(

              item.baseQuantity ??

                Number(item.quantity || 0) *

                  Number(item.variantQuantity || 1)

            );



            if (baseQuantity <= 0) return;



            stockToRestore[productId] =

              Number(stockToRestore[productId] || 0) +

              baseQuantity;

          });

        }



        const productEntries = Object.entries(stockToRestore);



        const productReads = [];



        for (const [productId, quantity] of productEntries) {

          const productRef = doc(db, "products", productId);

          const productSnapshot =

            await transaction.get(productRef);



          productReads.push({

            productRef,

            productSnapshot,

            quantity,

          });

        }



        // Répartir les montants encaissés entre les caisses qui les ont reçus.
        // Les paiements partiels peuvent avoir été réalisés pendant des sessions différentes.
        const paymentTotalsBySession = {};
        if (Array.isArray(currentSale.paymentHistory) && currentSale.paymentHistory.length > 0) {
          currentSale.paymentHistory.forEach((payment) => {
            const sessionId = payment.cashSessionId || currentSale.cashSessionId;
            if (!sessionId) return;
            paymentTotalsBySession[sessionId] = Number(paymentTotalsBySession[sessionId] || 0) + Number(payment.amount || 0);
          });
        } else if (currentSale.cashSessionId) {
          const received = Number((currentSale.amountReceived ?? currentSale.cashReceived ?? (currentSale.paymentStatus ? 0 : currentSale.total)) || 0);
          paymentTotalsBySession[currentSale.cashSessionId] = received;
        }

        const cashSessionReads = [];
        for (const [sessionId, collectedAmount] of Object.entries(paymentTotalsBySession)) {
          const cashRef = doc(db, "cashSessions", sessionId);
          const cashSnapshot = await transaction.get(cashRef);
          cashSessionReads.push({ sessionId, cashRef, cashSnapshot, collectedAmount });
        }

        // ==========================================

        // PHASE 2 : TOUTES LES ÉCRITURES

        // ==========================================



        for (const {

          productRef,

          productSnapshot,

          quantity,

        } of productReads) {

          if (!productSnapshot.exists()) {

            continue;

          }



          const productData = productSnapshot.data();



          if (

            productData.storeId &&

            productData.storeId !== storeId

          ) {

            continue;

          }



          transaction.update(productRef, {

            stock:

              Number(productData.stock || 0) +

              Number(quantity || 0),

            updatedAt: serverTimestamp(),

          });

        }



        for (const { sessionId, cashRef, cashSnapshot, collectedAmount } of cashSessionReads) {
          if (!cashSnapshot.exists()) continue;
          const cashData = cashSnapshot.data();
          const isOriginalSaleSession = sessionId === currentSale.cashSessionId;
          transaction.update(cashRef, {
            totalSales: Math.max(0, Number(cashData.totalSales || 0) - Number(collectedAmount || 0)),
            ...(isOriginalSaleSession ? {
              numberOfSales: Math.max(0, Number(cashData.numberOfSales || 0) - 1),
              cancelledSalesCount: Number(cashData.cancelledSalesCount || 0) + 1,
            } : {}),
            cancelledSalesAmount: Number(cashData.cancelledSalesAmount || 0) + Number(collectedAmount || 0),
            updatedAt: serverTimestamp(),
          });
        }

        transaction.update(saleRef, {

          status: "cancelled",

          cancelledAt: serverTimestamp(),



          cancelledBy: userId,

          cancelledByName: userName,

          cancelledByRole: userRole,



          cancellationAuthorizedBy:

            authorization?.authorizedBy || null,

          cancellationAuthorizedByName:

            authorization?.authorizedByName ||

            "Administrateur",

          cancellationAuthorizationType:

            authorization?.authorizationType ||

            "admin-session",



          stockRestored: true,

          updatedAt: serverTimestamp(),

        });

      });



      setSelectedSale((current) =>

        current?.id === sale.id

          ? {

              ...current,

              status: "cancelled",

              cancelledBy: userId,

              cancelledByName: userName,

              cancellationAuthorizedByName:

                authorization?.authorizedByName ||

                "Administrateur",

              stockRestored: true,

            }

          : current

      );

    } catch (error) {

      console.error("Erreur annulation :", error);



      if (error?.message === "ALREADY_CANCELLED") {

        alert("Cette vente a déjà été annulée.");

      } else if (error?.message === "SALE_NOT_FOUND") {

        alert("Cette vente n'existe plus.");

      } else if (error?.message === "INVALID_STORE") {

        alert("Cette vente n'appartient pas à ce magasin.");

      } else {

        alert(

          "Impossible d'annuler la vente. Vérifiez votre connexion et réessayez."

        );

      }



      throw error;

    } finally {

      setCancellingSaleId(null);

    }

  };



  // ==============================

  // SESSION INTROUVABLE

  // ==============================



  if (!session) {

    return (

      <div className={styles.page}>

        <div className={styles.emptyState}>

          <h2>Session introuvable</h2>



          <p>

            Reconnectez-vous au magasin pour consulter

            les ventes.

          </p>



          <button

            type="button"

            onClick={() => navigate("/pos")}

          >

            Retour au POS

          </button>

        </div>

      </div>

    );

  }



  return (

    <div className={styles.page}>

      <header className={styles.header}>

        <button

          type="button"

          className={styles.backButton}

          onClick={() => navigate("/pos")}

        >

          ←

        </button>



        <div>

          <h1>Historique des ventes</h1>



          <p>

            Consultez les ventes d’un jour précis ou d’une période passée.

          </p>

        </div>

      </header>



      <main className={styles.content}>

        <section className={styles.summaryGrid}>

          <div className={styles.summaryCard}>

            <span>Ventes de la période</span>

            <strong>{activeSales.length}</strong>

          </div>



          <div className={styles.summaryCard}>

            <span>Total vendu sur la période</span>

            <strong>{formatMoney(totalToday)}</strong>

          </div>



          <div className={styles.summaryCard}>
            <span>Montant encaissé sur la période</span>
            <strong>{formatMoney(collectedToday)}</strong>
          </div>

          <div className={styles.summaryCard}>

            <span>Ventes annulées</span>

            <strong>{cancelledSales.length}</strong>

          </div>

        </section>



        <section className={styles.salesSection}>

          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
            {[{ id: "today", label: "Aujourd’hui" }, { id: "yesterday", label: "Hier" }, { id: "last7", label: "7 derniers jours" }].map((item) => (
              <button key={item.id} type="button" onClick={() => setQuickDateRange(item.id)} aria-pressed={datePreset === item.id} style={{ padding: "9px 13px", borderRadius: 8, border: "1px solid #cbd5e1", background: datePreset === item.id ? "#1d4ed8" : "#fff", color: datePreset === item.id ? "#fff" : "#1e293b", fontWeight: 700, cursor: "pointer" }}>{item.label}</button>
            ))}
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "end", gap: 12, padding: 14, marginBottom: 18, background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 12 }}>
            <label style={{ display: "grid", gap: 5, fontSize: 13, fontWeight: 700, color: "#334155" }}>Du
              <input type="date" value={dateFrom} max={dateTo || undefined} onChange={(event) => { setDateFrom(event.target.value); setDatePreset("custom"); }} style={{ padding: 10, border: "1px solid #cbd5e1", borderRadius: 8, background: "#fff" }} />
            </label>
            <label style={{ display: "grid", gap: 5, fontSize: 13, fontWeight: 700, color: "#334155" }}>Au
              <input type="date" value={dateTo} min={dateFrom || undefined} onChange={(event) => { setDateTo(event.target.value); setDatePreset("custom"); }} style={{ padding: 10, border: "1px solid #cbd5e1", borderRadius: 8, background: "#fff" }} />
            </label>
            <button type="button" onClick={() => setQuickDateRange("today")} style={{ padding: "10px 14px", border: 0, borderRadius: 8, background: "#e2e8f0", color: "#1e293b", fontWeight: 700, cursor: "pointer" }}>Réinitialiser</button>
          </div>
          {dateFrom && dateTo && dateFrom > dateTo && <p role="alert" style={{ color: "#b91c1c" }}>La date de début doit être antérieure ou égale à la date de fin.</p>}

          <div className={styles.sectionHeader}>

            <div>

              <h2>

                Historique des ventes

              </h2>



              <p>

                Cliquez sur une vente pour voir son détail ou l’annuler si nécessaire.

              </p>

            </div>



            <span>{periodSales.length} vente(s)</span>

          </div>



          {loading ? (

            <div className={styles.message}>

              Chargement des ventes...

            </div>

          ) : periodSales.length === 0 ? (

            <div className={styles.message}>

              Aucune vente pour la période sélectionnée.

            </div>

          ) : (

            <div className={styles.salesList}>

              {periodSales.map((sale) => {

                const articleCount = Array.isArray(sale.items)

                  ? sale.items.reduce(

                      (sum, item) =>

                        sum + Number(item.quantity || 0),

                      0

                    )

                  : 0;



                return (

                  <button

                    type="button"

                    key={sale.id}

                    className={`${styles.saleCard} ${

                      sale.status === "cancelled"

                        ? styles.cancelledSale

                        : ""

                    }`}

                    onClick={() => setSelectedSale({ ...sale, amountReceived: getSaleReceivedAmount(sale), remainingAmount: getSaleRemainingAmount(sale) })}

                  >

                    <div className={styles.saleTop}>

                      <div>

                        <strong>

                          Vente #

                          {sale.saleNumber ||

                            sale.id.slice(0, 6)}

                        </strong>



                        <span>

                          {formatDate(

                            sale.offlineCreatedAt || sale.createdAt || sale.paidAt

                          )}{" "}

                          •{" "}

                          {formatTime(

                            sale.offlineCreatedAt || sale.createdAt || sale.paidAt

                          )}

                        </span>



                        {userRole === "admin" && (

                          <span>

                            Vendeur :{" "}

                            {sale.userName || "Utilisateur"}

                          </span>

                        )}

                      </div>



                      <strong className={styles.saleAmount}>

                        {formatMoney(sale.total)}

                      </strong>

                    </div>



                    <div className={styles.saleBottom}>

                      <span>

                        {articleCount} article

                        {articleCount > 1 ? "s" : ""}

                      </span>



                      <span

                        className={

                          sale.status === "cancelled"

                            ? styles.cancelledStatus

                            : sale.isPendingLocal
                            ? styles.paidStatus
                            : styles.paidStatus

                        }

                      >

                        {sale.status === "cancelled"

                          ? "ANNULÉE"

                          : sale.isPendingLocal
                          ? "EN ATTENTE DE SYNCHRO"
                          : sale.paymentStatus === "unpaid"
                          ? "NON ENCAISSÉE"
                          : sale.paymentStatus === "partial"
                          ? "PARTIELLEMENT PAYÉE"
                          : "PAYÉE"}

                      </span>

                    </div>

                  </button>

                );

              })}

            </div>

          )}

        </section>

        <section className={styles.salesSection} style={{ marginTop: 20 }}>
          <div className={styles.sectionHeader}>
            <div>
              <h2>Clients à crédit</h2>
              <p>Ventes non réglées ou partiellement réglées, même si elles datent d'un autre jour.</p>
            </div>
            <span>{outstandingSales.length} dette(s)</span>
          </div>

          {outstandingSales.length === 0 ? (
            <div className={styles.message}>Aucun montant restant à encaisser.</div>
          ) : (
            <div className={styles.salesList}>
              {outstandingSales.map((sale) => {
                const remaining = Number(
                  getSaleRemainingAmount(sale)
                );
                return (
                  <button
                    type="button"
                    key={sale.id}
                    className={styles.saleCard}
                    onClick={() => { setSelectedSale({ ...sale, amountReceived: getSaleReceivedAmount(sale), remainingAmount: getSaleRemainingAmount(sale) }); setPaymentAmount(""); }}
                  >
                    <div className={styles.saleTop}>
                      <div>
                        <strong>{sale.customerName || "Client sans nom"}</strong>
                        <span>Vente #{sale.saleNumber || sale.id.slice(0, 6)} • {formatDate(sale.offlineCreatedAt || sale.createdAt || sale.paidAt)}</span>
                        {sale.customerPhone && <span>{sale.customerPhone}</span>}
                      </div>
                      <strong className={styles.saleAmount}>{formatMoney(remaining)}</strong>
                    </div>
                    <div className={styles.saleBottom}>
                      <span>Reste à payer</span>
                      <span className={styles.paidStatus}>{sale.paymentStatus === "partial" ? "PARTIELLEMENT PAYÉE" : "NON ENCAISSÉE"}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </main>



      {selectedSale && (

        <div

          className={styles.modalOverlay}

          onClick={() => setSelectedSale(null)}

        >

          <div

            className={styles.saleModal}

            onClick={(event) => event.stopPropagation()}

          >

            <div className={styles.modalHeader}>

              <div>

                <h2>Détail de la vente</h2>



                <p>

                  {formatDate(

                    selectedSale.offlineCreatedAt || selectedSale.createdAt ||

                      selectedSale.paidAt

                  )}{" "}

                  à{" "}

                  {formatTime(

                    selectedSale.offlineCreatedAt || selectedSale.createdAt ||

                      selectedSale.paidAt

                  )}

                </p>

              </div>



              <button

                type="button"

                className={styles.closeButton}

                onClick={() => setSelectedSale(null)}

              >

                ×

              </button>

            </div>



            {selectedSale.isPendingLocal && (
                <p style={{padding:"10px 14px", background:"#fff7ed", color:"#9a3412", borderRadius:10, margin:"12px 16px"}}>
                  Vente enregistrée sur ce terminal, en attente de synchronisation avec Firebase.
                </p>
              )}
              <div className={styles.modalContent}>

              <div className={styles.saleInfo}>

                <div>

                  <span>Vendeur</span>

                  <strong>

                    {selectedSale.userName ||

                      "Utilisateur"}

                  </strong>

                </div>



                {(selectedSale.customerName || selectedSale.customerPhone) && (
                  <div>
                    <span>Client</span>
                    <strong>{selectedSale.customerName || "Nom non renseigné"}</strong>
                    {selectedSale.customerPhone && <small>{selectedSale.customerPhone}</small>}
                  </div>
                )}
                <div>

                  <span>Paiement</span>

                  <strong>

                    {selectedSale.paymentStatus === "unpaid"
                      ? "Vente à crédit"
                      : selectedSale.paymentMethod === "cash"
                      ? "Espèces"
                      : selectedSale.paymentMethod || "Espèces"}

                  </strong>

                </div>

              </div>



              <div className={styles.itemsList}>

                {Array.isArray(selectedSale.items) &&

                selectedSale.items.length > 0 ? (

                  selectedSale.items.map(

                    (item, index) => (

                      <div

                        className={styles.itemRow}

                        key={`${

                          item.productId || index

                        }-${index}`}

                      >

                        <div>

                          <strong>

                            {item.name || "Produit"}

                          </strong>



                          <span>

                            {item.variantType || "Unité"} ×{" "}
                            {Number(item.quantity || 0)}{" "}
                            • {formatMoney(item.price)} / unité

                          </span>

                        </div>



                        <strong>

                          {formatMoney(

                            Number(item.price || 0) *

                              Number(

                                item.quantity || 0

                              )

                          )}

                        </strong>

                      </div>

                    )

                  )

                ) : (

                  <div className={styles.noItems}>

                    Détail des articles indisponible.

                  </div>

                )}

              </div>



              <div className={styles.amounts}>

                <div>

                  <span>Total</span>

                  <strong>

                    {formatMoney(selectedSale.total)}

                  </strong>

                </div>



                <div>

                  <span>Montant reçu</span>

                  <strong>

                    {formatMoney(

                      selectedSale.amountReceived ??

                        selectedSale.cashReceived ??

                        (selectedSale.paymentStatus ? 0 : selectedSale.total)

                    )}

                  </strong>

                </div>



                <div>
                  <span>Reste à payer</span>
                  <strong>{formatMoney(selectedSale.remainingAmount ?? Math.max(0, Number(selectedSale.total || 0) - Number(selectedSale.amountReceived ?? selectedSale.cashReceived ?? (selectedSale.paymentStatus ? 0 : selectedSale.total))))}</strong>
                </div>

                <div>

                  <span>Monnaie rendue</span>

                  <strong>

                    {formatMoney(

                      selectedSale.change ??

                        selectedSale.changeAmount ??

                        0

                    )}

                  </strong>

                </div>

              </div>



              {Array.isArray(selectedSale.paymentHistory) && selectedSale.paymentHistory.length > 0 && (
                <div style={{ marginTop: 14, padding: 12, background: "#f8fafc", borderRadius: 10 }}>
                  <strong>Historique des paiements</strong>
                  {selectedSale.paymentHistory.map((payment, index) => (
                    <div key={`${payment.paidAt || index}-${index}`} style={{ display: "flex", justifyContent: "space-between", gap: 12, paddingTop: 8, fontSize: 13 }}>
                      <span>{formatDate(payment.paidAt)} {payment.userName ? `• ${payment.userName}` : ""}</span>
                      <strong>{formatMoney(payment.amount)}</strong>
                    </div>
                  ))}
                </div>
              )}

              {Array.isArray(selectedSale.correctionHistory) && selectedSale.correctionHistory.length > 0 && (
                <div style={{ marginTop: 14, padding: 12, background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 10 }}>
                  <strong>Historique des corrections développeur</strong>
                  {selectedSale.correctionHistory.map((correction, index) => (
                    <div key={`${correction.correctedAt || index}-${index}`} style={{ marginTop: 10, paddingTop: 10, borderTop: index ? "1px solid #e2e8f0" : "none", fontSize: 13 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                        <strong>{correction.correctedByName || "Administrateur"}</strong>
                        <span style={{ color: "#64748b" }}>{formatDate(correction.correctedAt)} {formatTime(correction.correctedAt)}</span>
                      </div>
                      <p style={{ margin: "5px 0", color: "#475569" }}>Motif : {correction.reason || "Non précisé"}</p>
                      <span style={{ color: "#64748b" }}>Total : {formatMoney(correction.before?.total)} → {formatMoney(correction.after?.total)}</span>
                    </div>
                  ))}
                </div>
              )}

              {selectedSale.status === "cancelled" && (

                <div className={styles.cancelledNotice}>

                  <strong>Cette vente a été annulée.</strong>



                  {selectedSale.cancelledByName && (

                    <span>

                      Annulée par :{" "}

                      {selectedSale.cancelledByName}

                    </span>

                  )}



                  {selectedSale

                    .cancellationAuthorizedByName && (

                    <span>

                      Autorisée par :{" "}

                      {

                        selectedSale

                          .cancellationAuthorizedByName

                      }

                    </span>

                  )}

                </div>

              )}

            </div>



            {selectedSale.status !== "cancelled" && !selectedSale.isPendingLocal && Number(selectedSale.remainingAmount ?? Math.max(0, Number(selectedSale.total || 0) - Number(selectedSale.amountReceived ?? selectedSale.cashReceived ?? (selectedSale.paymentStatus ? 0 : selectedSale.total)))) > 0 && (
              <div style={{ margin: "0 16px 16px", padding: 14, border: "1px solid #fed7aa", background: "#fff7ed", borderRadius: 12 }}>
                <strong>Enregistrer un paiement client</strong>
                <p style={{ margin: "6px 0 10px", fontSize: 13 }}>Le client peut régler sa dette en plusieurs fois.</p>
                <input
                  type="number"
                  min="1"
                  max={Number(selectedSale.remainingAmount ?? Math.max(0, Number(selectedSale.total || 0) - Number(selectedSale.amountReceived || 0)))}
                  inputMode="numeric"
                  value={paymentAmount}
                  onChange={(event) => setPaymentAmount(event.target.value)}
                  placeholder="Montant reçu en FC"
                  style={{ width: "100%", padding: 11, border: "1px solid #cbd5e1", borderRadius: 8, boxSizing: "border-box" }}
                />
                <button type="button" className={styles.closeModalButton} onClick={recordCustomerPayment} disabled={savingPayment || !paymentAmount || Number(paymentAmount) <= 0} style={{ marginTop: 10, width: "100%" }}>
                  {savingPayment ? "Enregistrement..." : "Enregistrer le paiement"}
                </button>
              </div>
            )}

            <div className={styles.modalFooter}>

              <button
                type="button"
                className={styles.closeModalButton}
                onClick={() => reprintSale(selectedSale)}
                disabled={printing}
              >
                {printing ? "Impression..." : "🖨 Réimprimer le ticket"}
              </button>

              

              {selectedSale.status !== "cancelled" && !selectedSale.isPendingLocal && sales.some(s => s.id === selectedSale.id) && (

                <button

                  type="button"

                  className={styles.cancelSaleButton}

                  onClick={() =>

                    requestCancellation(selectedSale)

                  }

                  disabled={

                    cancellingSaleId === selectedSale.id

                  }

                >

                  {cancellingSaleId === selectedSale.id

                    ? "Annulation..."

                    : "Annuler la vente"}

                </button>

              )}



              <button

                type="button"

                className={styles.closeModalButton}

                onClick={() => setSelectedSale(null)}

              >

                Fermer

              </button>

            </div>

          </div>

        </div>

      )}



      {showSaleEditModal && editingSale && (
        <div
          onClick={() => !savingSaleEdit && setShowSaleEditModal(false)}
          style={{ position: "fixed", inset: 0, zIndex: 1200, background: "rgba(15,23,42,.62)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
        >
          <div
            onClick={(event) => event.stopPropagation()}
            style={{ width: "min(920px, 100%)", maxHeight: "92vh", overflowY: "auto", background: "#fff", borderRadius: 14, boxShadow: "0 24px 70px rgba(0,0,0,.25)", padding: 20, color: "#0f172a" }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, marginBottom: 16 }}>
              <div>
                <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: ".08em", color: "#b45309" }}>OUTIL TEMPORAIRE • ADMINISTRATEUR</span>
                <h2 style={{ margin: "5px 0" }}>Correction d'une ancienne vente</h2>
                <p style={{ margin: 0, color: "#64748b", fontSize: 13 }}>Vente #{String(editingSale.id).slice(0, 12)} — les paiements déjà enregistrés sont conservés.</p>
              </div>
              <button type="button" onClick={() => setShowSaleEditModal(false)} disabled={savingSaleEdit} style={{ border: 0, background: "#f1f5f9", borderRadius: 8, padding: "7px 11px", fontSize: 20, cursor: "pointer" }}>×</button>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 12, marginBottom: 16 }}>
              <label style={{ display: "grid", gap: 5, fontSize: 13, fontWeight: 700 }}>Nom du client
                <input value={editCustomerName} onChange={(event) => setEditCustomerName(event.target.value)} style={{ padding: 10, border: "1px solid #cbd5e1", borderRadius: 8 }} />
              </label>
              <label style={{ display: "grid", gap: 5, fontSize: 13, fontWeight: 700 }}>Téléphone du client
                <input value={editCustomerPhone} onChange={(event) => setEditCustomerPhone(event.target.value)} style={{ padding: 10, border: "1px solid #cbd5e1", borderRadius: 8 }} />
              </label>
            </div>

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, margin: "18px 0 10px" }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>Articles de la vente</h3>
              <span style={{ color: "#64748b", fontSize: 12 }}>{editItems.length} ligne(s)</span>
            </div>

            <div style={{ display: "grid", gap: 10 }}>
              {editItems.map((item, index) => {
                const product = editProducts.find((entry) => entry.id === item.productId);
                const variants = Array.isArray(product?.variants) ? product.variants : [];
                return (
                  <div key={`${item.productId}-${index}`} style={{ border: "1px solid #e2e8f0", borderRadius: 10, padding: 12, display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(135px,1fr))", gap: 9, alignItems: "end" }}>
                    <label style={{ display: "grid", gap: 5, fontSize: 12, fontWeight: 700 }}>Produit
                      <select value={item.productId || ""} onChange={(event) => changeEditItemProduct(index, event.target.value)} style={{ minWidth: 0, width: "100%", padding: 9, border: "1px solid #cbd5e1", borderRadius: 7 }}>
                        <option value="">Choisir un produit</option>
                        {!product && item.productId && <option value={item.productId}>{item.name || "Produit introuvable"}</option>}
                        {editProducts.map((entry) => <option key={entry.id} value={entry.id}>{entry.productName || entry.name || entry.id}</option>)}
                      </select>
                    </label>
                    <label style={{ display: "grid", gap: 5, fontSize: 12, fontWeight: 700 }}>Variante
                      <select value={variants.length ? (item.variantType || "") : "__base"} onChange={(event) => {
                        if (event.target.value === "__base") {
                          if (product) updateEditItem(index, getProductBaseItem(product, null));
                        } else changeEditItemVariant(index, event.target.value);
                      }} disabled={!product} style={{ minWidth: 0, width: "100%", padding: 9, border: "1px solid #cbd5e1", borderRadius: 7 }}>
                        {variants.length ? variants.map((variant) => <option key={variant.type} value={variant.type}>{variant.type}</option>) : <option value="__base">{product?.stockUnit || "Unité"}</option>}
                      </select>
                    </label>
                    <label style={{ display: "grid", gap: 5, fontSize: 12, fontWeight: 700 }}>Quantité
                      <input type="number" min="0.001" step="any" value={item.quantity} onChange={(event) => updateEditItem(index, { quantity: event.target.value })} style={{ width: "100%", boxSizing: "border-box", padding: 9, border: "1px solid #cbd5e1", borderRadius: 7 }} />
                    </label>
                    <label style={{ display: "grid", gap: 5, fontSize: 12, fontWeight: 700 }}>Prix unitaire (FC)
                      <input type="number" min="0" step="any" value={item.price} onChange={(event) => updateEditItem(index, { price: event.target.value })} style={{ width: "100%", boxSizing: "border-box", padding: 9, border: "1px solid #cbd5e1", borderRadius: 7 }} />
                    </label>
                    <button type="button" onClick={() => setEditItems((current) => current.filter((_, itemIndex) => itemIndex !== index))} style={{ padding: 9, border: "1px solid #fecaca", color: "#b91c1c", background: "#fff", borderRadius: 7, cursor: "pointer" }}>Retirer</button>
                    <div style={{ gridColumn: "1 / -1", display: "flex", justifyContent: "space-between", gap: 8, color: "#64748b", fontSize: 12 }}>
                      <span>{item.variantType || item.stockUnit || "Unité"} • conversion stock : {Number(item.variantQuantity || 1)}</span>
                      <strong style={{ color: "#0f172a" }}>Sous-total : {formatMoney(Number(item.quantity || 0) * Number(item.price || 0))}</strong>
                    </div>
                  </div>
                );
              })}
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", margin: "14px 0 18px" }}>
              <select value={editNewProductId} onChange={(event) => setEditNewProductId(event.target.value)} style={{ flex: "1 1 240px", padding: 10, border: "1px solid #cbd5e1", borderRadius: 8 }}>
                <option value="">Ajouter un produit...</option>
                {editProducts.map((product) => <option key={product.id} value={product.id}>{product.productName || product.name || product.id}</option>)}
              </select>
              <button type="button" onClick={addEditItem} disabled={!editNewProductId} style={{ padding: "10px 14px", border: "1px solid #cbd5e1", borderRadius: 8, background: "#f8fafc", fontWeight: 700, cursor: "pointer" }}>+ Ajouter un article</button>
            </div>

            <div style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 10, padding: 14, display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))", gap: 10, marginBottom: 16 }}>
              <div><span style={{ color: "#64748b", fontSize: 12 }}>Nouveau total</span><strong style={{ display: "block", fontSize: 20 }}>{formatMoney(editItems.reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.price || 0), 0))}</strong></div>
              <div><span style={{ color: "#64748b", fontSize: 12 }}>Déjà encaissé (protégé)</span><strong style={{ display: "block", fontSize: 20 }}>{formatMoney(getSaleReceivedAmount(editingSale))}</strong></div>
              <div><span style={{ color: "#64748b", fontSize: 12 }}>Nouveau solde</span><strong style={{ display: "block", fontSize: 20 }}>{formatMoney(Math.max(0, editItems.reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.price || 0), 0) - getSaleReceivedAmount(editingSale)))}</strong></div>
            </div>

            <label style={{ display: "grid", gap: 6, marginBottom: 14, fontSize: 13, fontWeight: 700 }}>Motif obligatoire de la correction
              <textarea value={editReason} onChange={(event) => { setEditReason(event.target.value); setSaleEditError(""); }} rows={3} placeholder="Ex. : quantité mal saisie lors de la vente..." style={{ width: "100%", boxSizing: "border-box", padding: 10, border: "1px solid #cbd5e1", borderRadius: 8, resize: "vertical" }} />
            </label>

            <div style={{ background: "#fffbeb", border: "1px solid #fde68a", color: "#92400e", borderRadius: 8, padding: 11, fontSize: 12, marginBottom: 14 }}>
              Les paiements et leur historique ne seront pas modifiés. Le stock sera ajusté automatiquement. La correction sera bloquée si le nouveau total est inférieur à l'argent déjà encaissé ou si le stock devient insuffisant.
            </div>

            {saleEditError && <p role="alert" style={{ color: "#b91c1c", background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 8, padding: 10, fontSize: 13 }}>{saleEditError}</p>}

            <div style={{ display: "flex", justifyContent: "flex-end", flexWrap: "wrap", gap: 9 }}>
              <button type="button" onClick={() => setShowSaleEditModal(false)} disabled={savingSaleEdit} style={{ padding: "11px 15px", border: "1px solid #cbd5e1", borderRadius: 8, background: "#fff", fontWeight: 700, cursor: "pointer" }}>Annuler</button>
              <button type="button" onClick={saveSaleCorrection} disabled={savingSaleEdit || !editReason.trim() || !editItems.length} style={{ padding: "11px 16px", border: 0, borderRadius: 8, background: savingSaleEdit ? "#94a3b8" : "#1d4ed8", color: "#fff", fontWeight: 800, cursor: savingSaleEdit ? "wait" : "pointer" }}>{savingSaleEdit ? "Enregistrement..." : "Enregistrer la correction"}</button>
            </div>
          </div>
        </div>
      )}

      {showAdminCodeModal && saleToCancel && (

        <div

          className={styles.adminCodeOverlay}

          onClick={closeAdminCodeModal}

        >

          <form

            className={styles.adminCodeModal}

            onSubmit={confirmCancellationWithAdminCode}

            onClick={(event) => event.stopPropagation()}

          >

            <div className={styles.adminCodeIcon}>🔐</div>



            <h2>Autorisation administrateur</h2>



            <p>

              L'annulation de cette vente nécessite

              l'autorisation d'un administrateur.

            </p>



            <div className={styles.saleToCancelInfo}>

              <span>Vente à annuler</span>

              <strong>

                {formatMoney(saleToCancel.total)}

              </strong>

            </div>



            <label className={styles.adminCodeField}>

              <span>Code administrateur</span>



              <input

                type="password"

                inputMode="numeric"

                autoFocus

                autoComplete="off"

                value={adminCode}

                onChange={(event) => {

                  setAdminCode(event.target.value);

                  setAdminCodeError("");

                }}

                placeholder="Entrez le code"

                disabled={Boolean(cancellingSaleId)}

              />

            </label>



            {adminCodeError && (

              <div className={styles.adminCodeError}>

                {adminCodeError}

              </div>

            )}



            <div className={styles.adminCodeActions}>

              <button

                type="button"

                className={styles.adminCodeCancel}

                onClick={closeAdminCodeModal}

                disabled={Boolean(cancellingSaleId)}

              >

                Retour

              </button>



              <button

                type="submit"

                className={styles.adminCodeConfirm}

                disabled={Boolean(cancellingSaleId)}

              >

                {cancellingSaleId

                  ? "Annulation..."

                  : "Autoriser l'annulation"}

              </button>

            </div>

          </form>

        </div>

      )}

    </div>

  );

}



export default SalesHistory;
  