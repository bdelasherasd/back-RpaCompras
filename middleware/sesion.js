// Control de acceso del back. La sesión se crea en POST /usuario/login y queda en
// req.session.usuario; el navegador solo guarda la cookie.

const esAdmin = (usuario) => usuario.username === "admin";

// Exige haber iniciado sesión.
const exigirSesion = (req, res, next) => {
  if (!req.session.usuario) {
    return res
      .status(401)
      .send({ ok: false, error: "Su sesión venció. Vuelva a iniciar sesión." });
  }
  next();
};

// Exige ser el usuario "admin" (misma regla que PrivateLayout en el front).
const soloAdmin = (req, res, next) =>
  exigirSesion(req, res, () => {
    if (!esAdmin(req.session.usuario)) {
      return res.status(403).send({ ok: false, error: "No tiene permisos para esta acción" });
    }
    next();
  });

// Exige permiso sobre alguna de las pantallas que usan la ruta. Misma regla que
// PrivateLayout: una pantalla se bloquea solo si está en "aplicacions" y el usuario
// no la tiene en "privilegios" (rutasBloqueadas se calcula al iniciar sesión).
const permiso = (...pantallas) => (req, res, next) =>
  exigirSesion(req, res, () => {
    const { usuario } = req.session;
    const puede = pantallas.some((p) => !usuario.rutasBloqueadas.includes(`/dashboard/${p}`));
    if (!esAdmin(usuario) && !puede) {
      return res.status(403).send({ ok: false, error: "No tiene permisos para esta acción" });
    }
    next();
  });

module.exports = { esAdmin, exigirSesion, soloAdmin, permiso };
