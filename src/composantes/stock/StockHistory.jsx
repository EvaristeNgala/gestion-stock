
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  collection,
  onSnapshot,
  orderBy,
  query,
  where,
} from "firebase/firestore";
import { db } from "../../firebase";
import styles from "./StockHistory.module.css";

const dateKey = (date) => {
  const d = date instanceof Date ? date : date?.toDate?.();

  if (!d || Number.isNaN(d.getTime())) return "";

  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
};

const asDate = (value) => (value?.toDate ? value.toDate() : null);

const dateLabel = (value) =>
  asDate(value)?.toLocaleString("fr-FR") || "Date indisponible";

const typeLabel = (type) =>
  ({
    add: "Ajout",
    remove: "Retrait",
    correct: "Correction",
  }[type] || "Autre");

export default function StockHistory() {
  const navigate = useNavigate();

  let session = null;

  try {
    session = JSON.parse(localStorage.getItem("storeSession") || "null");
  } catch {}

  const storeId = session?.storeId || "";

  const [date, setDate] = useState(dateKey(new Date()));
  const [search, setSearch] = useState("");
  const [type, setType] = useState("all");
  const [records, setRecords] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Chargement de l'historique depuis Firestore
  useEffect(() => {
    if (!storeId) {
      setRecords([]);
      setLoading(false);
      setError("Aucun magasin connecté. Reconnectez-vous.");
      return;
    }

    setLoading(true);

    const q = query(
      collection(db, "stockAdjustments"),
      where("storeId", "==", storeId),
      orderBy("createdAt", "desc")
    );

    return onSnapshot(
      q,
      (snap) => {
        setRecords(
          snap.docs.map((d) => ({
            id: d.id,
            ...d.data(),
          }))
        );

        setLoading(false);
        setError("");
      },
      (err) => {
        console.error("Historique stock:", err);

        setLoading(false);

        setError(
          err.code === "failed-precondition"
            ? "Firestore demande un index. Vérifiez les index dans Firebase."
            : "Impossible de charger l'historique."
        );
      }
    );
  }, [storeId]);

  // Filtrage par date, recherche et type de mouvement
  const filtered = useMemo(() => {
    return records.filter((r) => {
      const d = asDate(r.createdAt);

      const text = [
        r.productName,
        r.categoryName,
        r.reason,
        r.createdByName,
      ]
        .filter(Boolean)
        .join(" ")
        .toLocaleLowerCase("fr");

      return (
        dateKey(d) === date &&
        (type === "all" || r.type === type) &&
        (!search.trim() ||
          text.includes(search.trim().toLocaleLowerCase("fr")))
      );
    });
  }, [records, date, type, search]);

  // Statistiques de la journée
  const stats = filtered.reduce(
    (a, r) => {
      a.count++;

      const qty = Number(r.quantityBase ?? r.quantity ?? 0);

      if (r.type === "add") a.add += qty;
      if (r.type === "remove") a.remove += qty;
      if (r.type === "correct") a.correct++;

      return a;
    },
    {
      count: 0,
      add: 0,
      remove: 0,
      correct: 0,
    }
  );

  return (
    <main className={styles.page}>
      {/* Bouton retour */}
      <button
        className={styles.back}
        onClick={() => navigate("/stock")}
      >
        ← Retour au stock
      </button>

      {/* En-tête */}
      <header className={styles.header}>
        <h1>Historique du stock</h1>
        <p>Consultez les ajustements enregistrés par journée.</p>
      </header>

      {/* Filtres */}
      <section className={styles.filters}>
        <label>
          Date à consulter
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>

        <label>
          Rechercher
          <input
            type="search"
            placeholder="Produit, motif, employé..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>

        <label>
          Type de mouvement
          <select
            value={type}
            onChange={(e) => setType(e.target.value)}
          >
            <option value="all">Tous</option>
            <option value="add">Ajouts</option>
            <option value="remove">Retraits</option>
            <option value="correct">Corrections</option>
          </select>
        </label>
      </section>

      {/* Statistiques */}
      <section className={styles.stats}>
        <article>
          <span>Opérations</span>
          <strong>{stats.count}</strong>
        </article>

        <article>
          <span>Quantité ajoutée</span>
          <strong className={styles.green}>
            +{stats.add.toLocaleString("fr-FR")}
          </strong>
        </article>

        <article>
          <span>Quantité retirée</span>
          <strong className={styles.red}>
            −{stats.remove.toLocaleString("fr-FR")}
          </strong>
        </article>

        <article>
          <span>Corrections</span>
          <strong>{stats.correct}</strong>
        </article>
      </section>

      {/* Messages */}
      {error && <p className={styles.error}>{error}</p>}

      {loading ? (
        <p className={styles.empty}>Chargement...</p>
      ) : filtered.length === 0 ? (
        <p className={styles.empty}>
          Aucun ajustement enregistré pour cette date.
        </p>
      ) : (
        /* Tableau général unique */
        <section className={styles.tableSection}>
          <div className={styles.sectionTitle}>
            <h2>
              Historique du {date.split("-").reverse().join("/")}
            </h2>

            <span>{filtered.length} ligne(s)</span>
          </div>

          <div className={styles.card}>
            <div className={styles.scroll}>
              <table>
                <thead>
                  <tr>
                    <th>Date et heure</th>
                    <th>Produit</th>
                    <th>Mouvement</th>
                    <th>Quantité</th>
                    <th>Stock avant</th>
                    <th>Stock après</th>
                    <th>Motif</th>
                    <th>Enregistré par</th>
                  </tr>
                </thead>

                <tbody>
                  {filtered.map((r) => (
                    <tr key={r.id}>
                      <td>{dateLabel(r.createdAt)}</td>

                      <td>
                        <b>{r.productName || "Produit"}</b>
                        <small>{r.categoryName || ""}</small>
                      </td>

                      <td>
                        <span
                          className={`${styles.badge} ${
                            styles[r.type] || ""
                          }`}
                        >
                          {typeLabel(r.type)}
                        </span>
                      </td>

                      <td>
                        {Number(r.quantity ?? 0).toLocaleString("fr-FR")}{" "}
                        {r.variantName || ""}

                        {r.quantityBase != null && (
                          <small>
                            Soit{" "}
                            {Number(r.quantityBase).toLocaleString("fr-FR")}{" "}
                            {r.baseUnit || ""}
                          </small>
                        )}
                      </td>

                      <td>
                        {Number(r.stockBefore ?? 0).toLocaleString("fr-FR")}{" "}
                        {r.baseUnit || ""}
                      </td>

                      <td>
                        {Number(r.stockAfter ?? 0).toLocaleString("fr-FR")}{" "}
                        {r.baseUnit || ""}
                      </td>

                      <td>{r.reason || "—"}</td>

                      <td>{r.createdByName || "Non renseigné"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}
    </main>
  );
}
