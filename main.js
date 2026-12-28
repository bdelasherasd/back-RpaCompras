var express = require("express");
const path = require("path");
const crypto = require("crypto");

require("dotenv").config({ path: "variables.env" });
var expressSanitizer = require("express-sanitizer");
var passport = require("passport");

var app = express();
app.set("trust proxy", 1); // trust first proxy
app.disable("x-powered-by");
// Cabeceras de seguridad. Sin HSTS ni upgrade-insecure-requests: el sitio funciona en HTTP.
app.use((req, res, next) => {
  res.set({
    "Content-Security-Policy":
      "script-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "SAMEORIGIN",
    "Referrer-Policy": "same-origin",
  });
  next();
});
app.use(
  require("express-session")({
    // Clave nueva en cada arranque: las sesiones viven en memoria y se pierden
    // igual al reiniciar.
    // shortcut: sesiones en memoria, usar un almacén compartido si el back corre en más de un proceso.
    secret: crypto.randomBytes(32).toString("hex"),
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: { httpOnly: true, sameSite: "strict", secure: "auto", maxAge: 8 * 60 * 60 * 1000 },
  }),
);
app.use(expressSanitizer());
app.use(express.json({ limit: "1mb" }));

const compression = require('compression');
app.use(compression());

app.use(express.static('build', {
  maxAge: '1y',
  etag: true
}));



var sequelize = require("./models/sequelizeConnection");
var sequelizeFin700 = require("./models/sequelizeFin700");




var task = require("./models/task");

const { exigirSesion } = require("./middleware/sesion");

// En /usuario cada ruta define su acceso, porque el login y la recuperación de clave son públicos.
var usuarioRoutes = require("./routes/usuario");
app.use("/usuario", usuarioRoutes);

var aplicacionRoutes = require("./routes/aplicacion");
app.use("/aplicacion", exigirSesion, aplicacionRoutes);

var privilegioRoutes = require("./routes/privilegio");
app.use("/privilegio", exigirSesion, privilegioRoutes);


var { RpaPedidoRoutes, reprogramaRpaPedidos } = require("./routes/rpaPedidos");
app.use("/rpaPedidos", exigirSesion, RpaPedidoRoutes);

var rpaOrdenCompraRoutes = require("./routes/rpaOrdenCompra");
app.use("/rpaOrdenCompra", exigirSesion, rpaOrdenCompraRoutes);

var cargaCombustiblesRoutes = require("./routes/cargaCombustibles");
app.use("/cargaCombustibles", exigirSesion, cargaCombustiblesRoutes);

var generadorOCRoutes = require("./routes/generadorOC");
app.use("/generadorOC", exigirSesion, generadorOCRoutes);

app.use(express.static(path.join(__dirname, "../front/dist")));

app.use("/pdfs", exigirSesion, express.static(path.join(__dirname, "./pdf")));

// Para cualquier otra ruta que no sea /api, devolver index.html
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "../front/dist", "index.html"));
});

var Port = process.env.PORT || "9999";
var Ip = process.env.HOST || "0.0.0.0";

app.listen(Port, Ip, async function () {
  console.log("Servidor ha Iniciado...");
  console.log("Port..." + Port);
  console.log("IP..." + Ip);

  global.tjobs = [];

  procesaTareas()
    .then((d) => {
      console.log("Tareas cargadas:", d.length);
    })
    .catch((err) => {
      console.error("Error cargando tareas:", err);
    });
});

var procesaTareas = async function () {
  console.log("Cargando tareas programadas...");

  let timeoutId;
  const timeout = new Promise((resolve, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error("task.findAll no respondió después de 30 segundos"));
    }, 30000);
  });

  try {
    const data = await Promise.race([
      task.findAll({
        order: [["idTask", "asc"]],
      }),
      timeout,
    ]);

    clearTimeout(timeoutId);
    //console.log("Tareas cargadas:", data.length);

    // /agendaCron guarda el horario como "APIPedidos". Vale solo el último.
    const ultima = data.filter((e) => e.aplicacion === "APIPedidos").at(-1);
    if (ultima) {
      reprogramaRpaPedidos(JSON.parse(ultima.taskdata), ultima.idTask);
    }

    return data;
  } catch (error) {
    clearTimeout(timeoutId);
    console.error("task.findAll falló:", error);
    throw error;
  }
};
