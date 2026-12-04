import { useEffect, useMemo, useState } from "react";
import {
  collection, doc, onSnapshot, query, runTransaction, serverTimestamp, where,
} from "firebase/firestore";
import { useNavigate, useSearchParams } from "react-router-dom";
import { db } from "../../firebase";

const getName = (p) => p?.productName || p?.name || "Produit sans nom";
const getUnit = (p) => p?.stockUnit || p?.unit || "unité";
const getVariants = (p) => Array.isArray(p?.variants) && p.variants.length
  ? p.variants
  : [{ type: getUnit(p), quantity: 1 }];
const getVariantName = (v) => v?.type || v?.name || v?.unit || "Unité";
const getConversion = (v) => {
  const n = Number(v?.quantity);
  return Number.isFinite(n) && n > 0 ? n : 1;
};
const asDate = (v) => v?.toDate ? v.toDate() : (v ? new Date(v) : null);
const formatDate = (v) => {
  const d = asDate(v);
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString("fr-FR") : "Date inconnue";
};
const today = () => { const d = new Date(); const offset = d.getTimezoneOffset(); return new Date(d.getTime() - offset * 60000).toISOString().slice(0, 10); };

export default function GestionPertes() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [session] = useState(() => {
    try { return JSON.parse(localStorage.getItem("storeSession") || "null"); }
    catch { return null; }
  });
  const storeId = session?.storeId || "";
  const userId = session?.uid || session?.userId || "";
  const userName = session?.userName || session?.name || session?.displayName || "Administrateur";
  const isAdmin = session?.role === "admin" && session?.loginMode === "admin";
  const tab = ["add", "history", "report"].includes(params.get("tab")) ? params.get("tab") : "add";
  const changeTab = (next) => setParams({ tab: next });

  const [products, setProducts] = useState([]);
  const [losses, setLosses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [items, setItems] = useState([]);
  const [reason, setReason] = useState("Abîmé");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [fromDate, setFromDate] = useState(today());
  const [toDate, setToDate] = useState(today());

  useEffect(() => {
    if (!isAdmin || !storeId) return;
    const unsubProducts = onSnapshot(query(collection(db, "products"), where("storeId", "==", storeId)), (snap) => {
      setProducts(snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(p => p.isActive !== false && p.status !== "inactive"));
    }, (e) => setMessage(e.message));
    const unsubLosses = onSnapshot(query(collection(db, "stockLosses"), where("storeId", "==", storeId)), (snap) => {
      setLosses(snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a,b) => (asDate(b.createdAt)?.getTime() || 0) - (asDate(a.createdAt)?.getTime() || 0)));
      setLoading(false);
    }, (e) => { setMessage(e.message); setLoading(false); });
    return () => { unsubProducts(); unsubLosses(); };
  }, [isAdmin, storeId]);

  const matchingProducts = useMemo(() => {
    const s = search.trim().toLocaleLowerCase("fr-FR");
    if (!s) return [];
    return products.filter(p => getName(p).toLocaleLowerCase("fr-FR").includes(s) && !items.some(i => i.productId === p.id)).slice(0, 12);
  }, [products, search, items]);

  const addProduct = (p) => {
    const variant = getVariants(p)[0];
    setItems(prev => [...prev, { productId: p.id, quantity: "1", variantIndex: 0 }]);
    setSearch(""); setMessage("");
  };
  const updateItem = (id, patch) => setItems(prev => prev.map(i => i.productId === id ? { ...i, ...patch } : i));

  const saveLoss = async (e) => {
    e?.preventDefault();
    if (saving) return;
    if (!isAdmin) return setMessage("Seul l'administrateur peut enregistrer une perte.");
    if (!storeId || !userId) return setMessage("Session du magasin introuvable. Reconnectez-vous.");
    if (!items.length) return setMessage("Ajoutez au moins un produit.");
    const prepared = items.map(i => {
      const p = products.find(x => x.id === i.productId);
      const variant = p ? getVariants(p)[Number(i.variantIndex) || 0] : null;
      const quantity = Number(i.quantity);
      const conversion = getConversion(variant);
      return { ...i, p, variant, quantity, conversion, quantityBase: quantity * conversion };
    });
    if (prepared.some(i => !i.p || !Number.isFinite(i.quantity) || i.quantity <= 0 || !Number.isFinite(i.quantityBase)))
      return setMessage("Vérifiez les produits et les quantités saisies.");
    setSaving(true); setMessage("");
    try {
      const productRefs = prepared.map(i => doc(db, "products", i.productId));
      const lossRefs = prepared.map(() => doc(collection(db, "stockLosses")));
      await runTransaction(db, async (tx) => {
        const snapshots = await Promise.all(productRefs.map(ref => tx.get(ref)));
        const updates = snapshots.map((snap, index) => {
          const item = prepared[index];
          if (!snap.exists()) throw new Error("Un produit sélectionné n'existe plus.");
          const data = snap.data();
          if (data.storeId !== storeId) throw new Error("Ce produit n'appartient pas à votre magasin.");
          const stock = Number(data.stock || 0);
          if (stock < item.quantityBase) throw new Error(`Stock insuffisant pour ${getName(data)}. Disponible : ${stock} ${getUnit(data)}.`);
          return { data, stock, next: stock - item.quantityBase };
        });
        updates.forEach(({data, stock, next}, index) => {
          const item = prepared[index];
          tx.update(productRefs[index], { stock: next });
          tx.set(lossRefs[index], {
            storeId, productId: item.productId, productName: getName(data),
            quantity: item.quantity, variantName: getVariantName(item.variant),
            conversion: item.conversion, quantityBase: item.quantityBase,
            stockUnit: getUnit(data), stockBefore: stock, stockAfter: next,
            reason, note: note.trim(), status: "validated",
            createdAt: serverTimestamp(), createdBy: userId, createdByName: userName,
            createdByRole: session?.role || "admin",
          });
        });
      });
      setItems([]); setReason("Abîmé"); setNote(""); setMessage("Perte(s) enregistrée(s). Le stock a été mis à jour.");
      changeTab("history");
    } catch (err) { setMessage(err.message || "Impossible d'enregistrer la perte."); }
    finally { setSaving(false); }
  };

  const filteredLosses = useMemo(() => losses.filter(l => {
    const d = asDate(l.createdAt);
    if (!d) return false;
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const start = fromDate ? new Date(`${fromDate}T00:00:00`).getTime() : -Infinity;
    const end = toDate ? new Date(`${toDate}T23:59:59.999`).getTime() : Infinity;
    return day >= start && day <= end;
  }), [losses, fromDate, toDate]);
  const grouped = useMemo(() => {
    const map = new Map();
    filteredLosses.forEach(l => {
      const key = l.productId || l.productName;
      const old = map.get(key) || { name: l.productName || "Produit", quantityBase: 0, unit: l.stockUnit || "unité", count: 0 };
      old.quantityBase += Number(l.quantityBase ?? l.quantity ?? 0); old.count += 1; map.set(key, old);
    });
    return [...map.values()].sort((a,b) => b.quantityBase-a.quantityBase);
  }, [filteredLosses]);
  const totalBase = filteredLosses.reduce((s,l) => s + Number(l.quantityBase ?? l.quantity ?? 0), 0);

  if (!isAdmin) return <main style={page}><h2>Accès réservé à l'administrateur</h2><button onClick={() => navigate("/dashboard")}>Retour au Dashboard</button></main>;
  if (!storeId) return <main style={page}>Session du magasin introuvable. Veuillez vous reconnecter.</main>;

  return <main style={page}>
    <header style={header}><div><button style={back} onClick={() => navigate("/dashboard")}>← Dashboard</button><h1 style={{margin:"12px 0 4px"}}>Gestion des pertes</h1><p style={{margin:0,color:"#64748b"}}>Suivez les produits perdus et les mouvements de stock.</p></div></header>
    <nav style={tabs}>
      {[ ["add","＋ Ajouter une perte"], ["history","Historique des pertes"], ["report","Rapport par période"] ].map(([key,label]) => <button key={key} onClick={() => changeTab(key)} style={{...tabButton, ...(tab===key?activeTab:{})}}>{label}</button>)}
    </nav>
    {message && <p role="status" style={notice}>{message}</p>}
    {tab === "add" && <section style={panel}>
      <h2 style={h2}>Nouvelle perte</h2><p style={muted}>Les quantités saisies sont converties en unités de stock. Le mouvement est enregistré séparément des ventes et dépenses.</p>
      <label style={label}>Rechercher un produit<input style={field} value={search} onChange={e=>setSearch(e.target.value)} placeholder="Nom du produit..." /></label>
      {matchingProducts.length>0 && <div style={suggestions}>{matchingProducts.map(p=><button key={p.id} style={suggestion} onClick={()=>addProduct(p)}><span><b>{getName(p)}</b><small style={muted}>Stock : {Number(p.stock||0)} {getUnit(p)}</small></span><b>＋ Ajouter</b></button>)}</div>}
      <h3>Produits sélectionnés ({items.length})</h3>
      {items.map(item=>{const p=products.find(x=>x.id===item.productId); if(!p)return null; const variants=getVariants(p); const variant=variants[Number(item.variantIndex)||0]; const base=Number(item.quantity||0)*getConversion(variant); return <div key={p.id} style={itemRow}>
        <div style={{flex:1,minWidth:150}}><b>{getName(p)}</b><small style={muted}>Stock disponible : {Number(p.stock||0)} {getUnit(p)}</small></div>
        <label style={label}>Unité<select style={field} value={item.variantIndex} onChange={e=>updateItem(p.id,{variantIndex:Number(e.target.value)})}>{variants.map((v,i)=><option key={i} value={i}>{getVariantName(v)} (×{getConversion(v)})</option>)}</select></label>
        <label style={label}>Quantité<input style={field} type="number" min="0.01" step="any" value={item.quantity} onChange={e=>updateItem(p.id,{quantity:e.target.value})}/></label>
        <small style={muted}>Déduction : {Number.isFinite(base)?base:0} {getUnit(p)}</small>
        <button style={remove} onClick={()=>setItems(prev=>prev.filter(x=>x.productId!==p.id))}>Retirer</button>
      </div>})}
      <div style={twoCols}><label style={label}>Motif<select style={field} value={reason} onChange={e=>setReason(e.target.value)}><option>Abîmé</option><option>Cassé</option><option>Périmé</option><option>Détérioré</option><option>Autre</option></select></label><label style={label}>Observation (facultative)<input style={field} value={note} onChange={e=>setNote(e.target.value)} placeholder="Précision..."/></label></div>
      <button style={primary} disabled={saving||!items.length} onClick={saveLoss}>{saving?"Enregistrement...":"Confirmer la perte"}</button>
    </section>}
    {tab === "history" && <section style={panel}><h2 style={h2}>Historique des pertes</h2><DateFilters fromDate={fromDate} toDate={toDate} setFromDate={setFromDate} setToDate={setToDate}/>{loading?"Chargement...":filteredLosses.length===0?<p style={muted}>Aucune perte pour cette période.</p>:<div style={tableWrap}><table style={table}><thead><tr><th>Date</th><th>Produit</th><th>Quantité</th><th>Motif</th><th>Enregistré par</th></tr></thead><tbody>{filteredLosses.map(l=><tr key={l.id}><td>{formatDate(l.createdAt)}</td><td>{l.productName}</td><td>{l.quantity} {l.variantName} <small style={muted}>(−{l.quantityBase} {l.stockUnit})</small></td><td>{l.reason}</td><td>{l.createdByName||"Administrateur"}</td></tr>)}</tbody></table></div>}</section>}
    {tab === "report" && <section style={panel}><h2 style={h2}>Rapport des pertes</h2><DateFilters fromDate={fromDate} toDate={toDate} setFromDate={setFromDate} setToDate={setToDate}/><div style={summaryGrid}><div style={summaryCard}><small>Nombre d'enregistrements</small><strong>{filteredLosses.length}</strong></div><div style={summaryCard}><small>Quantité totale retirée du stock</small><strong>{totalBase.toLocaleString("fr-FR")} unités de base</strong></div></div><h3>Détail par produit</h3>{grouped.length===0?<p style={muted}>Aucune perte sur cette période.</p>:<div style={tableWrap}><table style={table}><thead><tr><th>Produit</th><th>Quantité retirée</th><th>Nombre de pertes</th></tr></thead><tbody>{grouped.map((g,i)=><tr key={i}><td>{g.name}</td><td>{g.quantityBase.toLocaleString("fr-FR")} {g.unit}</td><td>{g.count}</td></tr>)}</tbody></table></div>}</section>}
  </main>;
}
function DateFilters({fromDate,toDate,setFromDate,setToDate}) { return <div style={filters}><label style={label}>Du<input style={field} type="date" value={fromDate} onChange={e=>setFromDate(e.target.value)}/></label><label style={label}>Au<input style={field} type="date" value={toDate} onChange={e=>setToDate(e.target.value)}/></label><button style={secondary} onClick={()=>{setFromDate("");setToDate("");}}>Toute la période</button></div>; }
const page={maxWidth:1200,margin:"0 auto",padding:20,color:"#172033"};
const header={display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:20};
const back={border:0,background:"#eef2f7",padding:"9px 13px",borderRadius:8,cursor:"pointer"};
const tabs={display:"flex",gap:8,flexWrap:"wrap",marginBottom:18};
const tabButton={border:"1px solid #dbe2ea",background:"#fff",padding:"11px 14px",borderRadius:9,cursor:"pointer",fontWeight:600};
const activeTab={background:"#1d4ed8",color:"#fff",borderColor:"#1d4ed8"};
const panel={background:"#fff",border:"1px solid #e2e8f0",borderRadius:14,padding:18,boxShadow:"0 4px 16px rgba(15,23,42,.04)"};
const h2={margin:"0 0 8px"}; const muted={display:"block",color:"#64748b",fontSize:13,marginTop:4};
const label={display:"grid",gap:6,fontSize:13,fontWeight:650,minWidth:140};
const field={boxSizing:"border-box",width:"100%",padding:10,border:"1px solid #cbd5e1",borderRadius:8,background:"#fff",fontSize:14};
const suggestions={display:"grid",gap:6,maxHeight:240,overflowY:"auto",marginTop:8};
const suggestion={display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,textAlign:"left",padding:12,border:"1px solid #e2e8f0",borderRadius:8,background:"#f8fafc",cursor:"pointer"};
const itemRow={display:"flex",alignItems:"end",gap:10,flexWrap:"wrap",padding:"12px 0",borderBottom:"1px solid #e2e8f0"};
const remove={border:0,background:"#fee2e2",color:"#b91c1c",padding:10,borderRadius:8,cursor:"pointer"};
const twoCols={display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:12,marginTop:18};
const primary={marginTop:18,border:0,background:"#b91c1c",color:"#fff",fontWeight:700,padding:"12px 18px",borderRadius:9,cursor:"pointer"};
const secondary={border:"1px solid #cbd5e1",background:"#fff",padding:"10px 12px",borderRadius:8,cursor:"pointer",alignSelf:"end"};
const notice={padding:12,borderRadius:8,background:"#fff7ed",color:"#9a3412"};
const filters={display:"flex",gap:12,alignItems:"end",flexWrap:"wrap",margin:"16px 0"};
const summaryGrid={display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(190px,1fr))",gap:12,margin:"18px 0"};
const summaryCard={display:"grid",gap:8,padding:16,border:"1px solid #e2e8f0",borderRadius:10,background:"#f8fafc"};
const tableWrap={overflowX:"auto"}; const table={width:"100%",borderCollapse:"collapse",minWidth:620};
