
import { Navigate, useLocation } from "react-router-dom";

function ProtectedRoute({ children, permission }) {
  const location = useLocation();

  let session = null;

  try {
    const saved = localStorage.getItem("storeSession");
    session = saved ? JSON.parse(saved) : null;
  } catch (error) {
    console.error("Session invalide :", error);
    localStorage.removeItem("storeSession");
  }

  // Toute session doit posséder un magasin et un identifiant utilisateur.
  if (!session?.storeId || !(session.uid || session.userId)) {
    return <Navigate to="/" replace />;
  }

  const role = session.role;
  const loginMode = session.loginMode;
  const permissions = session.permissions || {};

  console.log("[PROTECTED ROUTE]", {
  path: location.pathname,
  storeId: session?.storeId,
  role: session?.role,
  loginMode: session?.loginMode,
  permission,
  permissionValue: permissions[permission],
});

  // Administrateur : accès à tous les modules.
  // Tolère les anciennes sessions sans loginMode.
  const isAdmin =
    role === "admin" &&
    loginMode !== "employeeCode" &&
    loginMode !== "employee";

  if (isAdmin) {
    return children;
  }

  // Connexion employé uniquement par code.
  const employeeLogin =
    loginMode === "employeeCode" ||
    loginMode === "employee";

  if (!employeeLogin || !["cashier", "manager"].includes(role)) {
    return (
      <Navigate
        to="/"
        replace
        state={{ from: location.pathname, accessDenied: true }}
      />
    );
  }

  // Vérification de la permission demandée.
  if (permission && permissions[permission] !== true) {
    return (
      <Navigate
        to="/dashboard"
        replace
        state={{ from: location.pathname, accessDenied: true }}
      />
    );
  }

  // Accès au Dashboard des employés.
  if (!permission) {
    const dashboardPermissions = [
      "products",
      "stock",
      "stockAdjustment",
      "sales",
      "expenses",
      "reports",
      "settings",
      "calendar",
      "cash-history",
      "pos",
    ];

    const hasAccess = dashboardPermissions.some(
      (key) => permissions[key] === true
    );

    if (!hasAccess) {
      return <Navigate to="/" replace />;
    }
  }

  return children;
}

export default ProtectedRoute;
