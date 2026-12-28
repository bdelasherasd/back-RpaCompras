// Pruebas del control de acceso y de la recuperación de contraseña.
// No usan la base de datos ni envían correos. Ejecutar en back: node --test
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const Module = require("node:module");
const CryptoJS = require("crypto-js");
const bcrypt = require("bcrypt");

const usuarios = [
  { idUsuario: 1, username: "admin", email: "admin@demo.test", password: bcrypt.hashSync("clave-admin", 4) },
  { idUsuario: 2, username: "ana", email: "ana@demo.test", password: bcrypt.hashSync("clave-ana", 4) },
];
const consultas = [];
const correos = [];
const cargadas = [];
let falla = false; // simula que el servidor de correo no responde

const sequelize = {
  QueryTypes: { SELECT: "SELECT", UPDATE: "UPDATE" },
  query: async (sql, { replacements = {}, type } = {}) => {
    consultas.push({ sql, replacements });
    let filas = [];
    if (/^update usuarios/.test(sql)) {
      usuarios.find((u) => u.email === replacements.email).password = replacements.password;
    } else if (/from usuarios/.test(sql)) {
      filas = usuarios.filter((u) => u.email === replacements.email).map((u) => ({ ...u }));
    } else if (/from aplicacions a/.test(sql)) {
      filas = [{ ruta: "/dashboard/combustibles" }];
    }
    if (/GlbT_|ExiT_|LogT_/i.test(sql)) filas = [{ Perid: 9 }]; // Fin700: todo existe
    return type ? filas : [filas];
  },
};
const falsos = {
  "../models/sequelizeConnection": sequelize,
  "../models/sequelizeFin700": sequelize,
  "../models/usuario": {},
  "../models/rpaPedidos": {},
  "../models/rpaCombustibles": { findOne: async () => null, create: async (fila) => cargadas.push(fila) },
  "../middleware/showLog": () => {},
  "./rpaPedidos": { getCantidadMonedas: async () => 1 },
  nodemailer: { createTransport: () => ({ sendMail: (m, cb) => { if (falla) return cb(new Error("sin correo")); correos.push(m); cb(null, {}); } }) },
};
const cargar = Module._load;
Module._load = function (nombre, ...resto) {
  return falsos[nombre] ?? cargar.call(this, nombre, ...resto);
};

let servidor, base;
let equipo = "10.0.0.1"; // dirección desde la que llegan las peticiones
before(async () => {
  const express = require("express");
  const { exigirSesion } = require("../middleware/sesion");
  const app = express();
  app.use((req, res, next) => {
    Object.defineProperty(req.socket, "remoteAddress", { value: equipo, configurable: true });
    next();
  });
  app.use(require("express-session")({ secret: "prueba", resave: false, saveUninitialized: false }));
  app.use(require("express-sanitizer")());
  app.use(express.json());
  app.use("/usuario", require("../routes/usuario"));
  app.use("/generadorOC", exigirSesion, require("../routes/generadorOc"));
  app.use("/cargaCombustibles", exigirSesion, require("../routes/cargaCombustibles"));
  servidor = app.listen(0);
  await new Promise((ok) => servidor.once("listening", ok));
  base = `http://localhost:${servidor.address().port}`;
});
after(() => servidor.close());

const post = (ruta, body, cookie = "") =>
  fetch(base + ruta, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie },
    body: JSON.stringify(body),
  });
const login = async (email, password) => {
  const data = CryptoJS.AES.encrypt(JSON.stringify({ email, password }), "ZP7777").toString();
  const res = await post("/usuario/login", { data });
  return { datos: await res.json(), cookie: (res.headers.get("set-cookie") || "").split(";")[0] };
};
const pedirCodigo = async (email) => {
  const res = await fetch(`${base}/usuario/recoverGetCodigo/${email}`);
  return { respuesta: await res.json(), codigo: correos.at(-1)?.html.match(/\d{6}/)[0] };
};

test("sin sesión el back responde 401", async () => {
  assert.equal((await fetch(`${base}/generadorOC/listVisadores`)).status, 401);
  assert.equal((await fetch(`${base}/usuario/listUsers`)).status, 401);
  assert.equal((await post("/generadorOC/reinsertar", { idSc: 1, idContacto: 1 })).status, 401);
});

test("el login abre la sesión, no entrega la clave y respeta los permisos", async () => {
  assert.ok((await login("ana@demo.test", "otra-clave")).datos.error);
  const { datos, cookie } = await login("ana@demo.test", "clave-ana");
  assert.equal(datos.error, false);
  assert.equal(datos.password, undefined);
  const pedir = (ruta) => fetch(base + ruta, { headers: { cookie } });
  assert.equal((await pedir("/generadorOC/listVisadores")).status, 200); // la usa también el ejecutor
  assert.equal((await pedir("/generadorOC/combustibles/planilla")).status, 403); // pantalla bloqueada
  assert.equal((await pedir("/usuario/listUsers")).status, 403); // solo admin

  await post("/usuario/logout", {}, cookie);
  assert.equal((await pedir("/generadorOC/listVisadores")).status, 401);
});

test("el login se bloquea 15 minutos tras 5 contraseñas incorrectas", async (t) => {
  usuarios.push(
    { idUsuario: 4, username: "eva", email: "eva@demo.test", password: bcrypt.hashSync("clave-eva", 4) },
    { idUsuario: 5, username: "sol", email: "sol@demo.test", password: bcrypt.hashSync("clave-sol", 4) },
  );
  const entrar = async (email, password) => (await login(email, password)).datos;

  // Entrar bien reinicia la cuenta.
  for (let i = 0; i < 4; i++) await entrar("eva@demo.test", "mala");
  assert.equal((await entrar("eva@demo.test", "clave-eva")).error, false);

  // Todas a la vez: tampoco pasan más de 5.
  const juntos = await Promise.all(Array.from({ length: 8 }, () => entrar("eva@demo.test", "mala")));
  assert.equal(juntos.filter((r) => r.bloqueado).length, 3);

  // Bloqueado aunque la contraseña sea correcta y se falsee la dirección.
  const data = CryptoJS.AES.encrypt(JSON.stringify({ email: "eva@demo.test", password: "clave-eva" }), "ZP7777").toString();
  const res = await fetch(`${base}/usuario/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": "9.9.9.9" },
    body: JSON.stringify({ data }),
  });
  assert.equal(res.status, 429);
  assert.match((await res.json()).error, /en 15 minuto/);

  assert.equal((await entrar("sol@demo.test", "clave-sol")).error, false); // otro usuario sigue entrando
  for (let i = 0; i < 5; i++) await entrar("nadie@demo.test", "mala");
  assert.ok((await entrar("nadie@demo.test", "mala")).bloqueado); // no revela si el correo existe

  // Recuperar la contraseña quita el bloqueo, también el de otro equipo.
  for (equipo of ["10.0.0.2", "10.0.0.1"]) {
    for (let i = 0; i < 5; i++) await entrar("sol@demo.test", "mala");
  }
  assert.ok((await entrar("SOL@demo.test ", "clave-sol")).bloqueado);
  const { codigo } = await pedirCodigo("sol@demo.test");
  await post("/usuario/recoverUpdatePassword", { email: "sol@demo.test", password: "clave-nueva", codigo });
  for (equipo of ["10.0.0.2", "10.0.0.1"]) {
    assert.equal((await entrar("sol@demo.test", "clave-nueva")).error, false);
  }

  const ahora = Date.now();
  t.mock.method(Date, "now", () => ahora + 16 * 60 * 1000);
  assert.equal((await entrar("eva@demo.test", "clave-eva")).error, false);
});

test("admin entra a todo", async () => {
  const { cookie } = await login("admin@demo.test", "clave-admin");
  const res = await fetch(`${base}/generadorOC/combustibles/planilla`, { headers: { cookie } });
  assert.equal(res.status, 200);
});

test("los datos de la petición viajan como parámetros", async () => {
  const { cookie } = await login("ana@demo.test", "clave-ana");
  await post("/generadorOC/reinsertar", { idSc: 7, idContacto: 33 }, cookie);
  const { sql, replacements } = consultas.at(-1);
  assert.match(sql, /EntConId = :idContacto.*id = :id/);
  assert.deepEqual(replacements, { idContacto: 33, id: 7 });
});

test("recuperar contraseña: el código solo llega por correo y sirve una vez", async () => {
  const { respuesta, codigo } = await pedirCodigo("ana@demo.test");
  assert.deepEqual(respuesta, { error: false });
  const datos = { email: "ana@demo.test", password: "clave-nueva" };

  assert.equal((await post("/usuario/recoverUpdatePassword", datos)).status, 400); // sin código
  assert.equal((await post("/usuario/recoverUpdatePassword", { ...datos, codigo: "1" })).status, 400);
  assert.ok((await login("ana@demo.test", "clave-ana")).datos.error === false); // sigue la anterior
  assert.equal((await post("/usuario/recoverUpdatePassword", { ...datos, codigo })).status, 200);
  assert.equal((await login("ana@demo.test", "clave-nueva")).datos.error, false);
  assert.equal((await post("/usuario/recoverUpdatePassword", { ...datos, codigo })).status, 400); // ya usado
});

test("recuperar contraseña: vence, limita intentos y envíos, y no revela correos", async (t) => {
  const email = "admin@demo.test";
  const datos = { email, password: "clave-nueva" };
  const antes = correos.length;
  assert.deepEqual((await pedirCodigo("nadie@demo.test")).respuesta, { error: false });
  assert.equal(correos.length, antes);

  let { codigo } = await pedirCodigo(email);
  for (let i = 0; i < 5; i++) await post("/usuario/recoverUpdatePassword", { ...datos, codigo: "1" });
  assert.equal((await post("/usuario/recoverUpdatePassword", { ...datos, codigo })).status, 400);

  ({ codigo } = await pedirCodigo(email));
  const ahora = Date.now();
  t.mock.method(Date, "now", () => ahora + 11 * 60 * 1000);
  assert.equal((await post("/usuario/recoverUpdatePassword", { ...datos, codigo })).status, 400);
  t.mock.restoreAll();

  await pedirCodigo(email);
  await pedirCodigo(email); // cuarto en una hora: no se envía
  assert.equal(correos.length, antes + 3);
});

test("recuperar contraseña: un correo que falla no gasta el límite por hora", async () => {
  usuarios.push({ idUsuario: 3, username: "leo", email: "leo@demo.test", password: "x" });
  const antes = correos.length;
  falla = true;
  for (let i = 0; i < 3; i++) await pedirCodigo("leo@demo.test");
  falla = false;
  await pedirCodigo("leo@demo.test");
  assert.equal(correos.length, antes + 1);
});

test("la planilla de Combustibles se carga con los encabezados con salto de línea", async () => {
  const XLSX = require("xlsx");
  const { cookie } = await login("admin@demo.test", "clave-admin");
  const fila = {
    "Fecha ingreso": 46000, Factura: 1, GD: 1, Empresa: "Demo", "N° Empresa": 3, "Fecha proceso": 46000,
    "Centro consumo": "0101", "RUT proveedor": "76.123.456-7", Contacto: "Ana", Glosa: "Diesel",
    "N° solicitud (ID Forms)": 55, Solicitante: "Ana", Aprobador: "Leo", "Forma Pago\n(Numero de cod)": 2,
    "Tipo proyecto": 1, "N° proyecto": 12, "Tipo documento": 33, "Número documento": 1, "Código producto": "O'1",
    "Cantidad Comprar": 5, Bodega: 7, "Precio unitario neto ($/L)": 900, "Código IE": 4, "% IE real": 1, "N° OC": 0,
  };
  const hoja = XLSX.utils.json_to_sheet([fila, fila], { origin: "A2" });
  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, hoja, "BD");
  const form = new FormData();
  form.append("file", new File([XLSX.write(libro, { type: "buffer", bookType: "xlsx" })], "planilla.xlsx"));
  const res = await fetch(`${base}/cargaCombustibles/upload`, { method: "POST", headers: { cookie }, body: form });
  assert.deepEqual(await res.json(), { message: "Archivo procesado correctamente", ok: true });
  assert.equal(cargadas[0].formaPago, 2);
  assert.ok(consultas.some((c) => c.replacements.codigo === "O'1")); // no va dentro del SQL
});
