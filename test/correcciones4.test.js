// Pruebas de "En revisión": qué se puede forzar, motivo obligatorio, rechazo definitivo
// y eliminar de la lista. Usan una base simulada. Ejecutar en back-server: node --test
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert");
const Module = require("node:module");
const express = require("express");
const { Op } = require("sequelize");

let filas; // tabla rpaPedidos simulada
let contactos; // contactos del proveedor en Fin700

// Fila en revisión por diferencia de monto: es la que se puede forzar.
const fila = (id, cambios) => ({
  id, empId: 1, nroPedido: 1000 + id, archivo: "a.pdf", NroOc: 0, porValidar: false, okParaOC: false,
  okRut: true, okTotal: false, okMoneda: true, correlativo: 5, cantidadMonedas: 1, rutPedido: "1-9",
  totalPedido: 100, monedaPedido: "$", iaMoneda: "$", eliminado: null, usuarioAutorizador: null,
  observacionForzamiento: null, createdAt: "2026-12-28T15:00:00.000Z", ...cambios,
});
const cumple = (f, where) =>
  Object.entries(where).every(([campo, valor]) =>
    valor?.[Op.or] ? valor[Op.or].includes(f[campo]) : f[campo] === valor);
const modelo = {
  findByPk: async (id) => filas.find((f) => f.id === id) ?? null,
  update: async (cambios, { where }) => {
    const afectadas = filas.filter((f) => cumple(f, where));
    afectadas.forEach((f) => Object.assign(f, cambios));
    return [afectadas.length];
  },
  destroy: async ({ where }) => {
    const antes = filas.length;
    filas = filas.filter((f) => !cumple(f, where));
    return antes - filas.length;
  },
};
const sequelize = {
  QueryTypes: { SELECT: "SELECT", UPDATE: "UPDATE" },
  query: async (sql, { replacements } = {}) => {
    if (/pRpaGetPedidosColaVO2/.test(sql))
      return filas.filter((f) => !f.eliminado && !f.NroOc).map((f) => ({ id: f.id, idSc: f.nroPedido, estado: "rechazada" }));
    if (/GlbT_EntidadContacto/.test(sql)) return contactos;
    if (/set observacionForzamiento/.test(sql))
      return modelo.update({ observacionForzamiento: replacements.observacionForzamiento }, { where: { id: replacements.idSc } });
    return filas;
  },
};
const falsos = {
  "../models/sequelizeConnection": sequelize,
  "../models/sequelizeFin700": sequelize,
  "../models/rpaPedidos": modelo,
  "../middleware/showLog": () => {},
  "../middleware/sesion": {
    permiso: () => (req, res, next) => { req.session = { usuario: { email: "ana@qa.cl" } }; next(); },
  },
  "./rpaPedidos": { getCantidadMonedas: async () => 1 },
};
const cargar = Module._load;
Module._load = (nombre, ...resto) => falsos[nombre] ?? cargar(nombre, ...resto);

let servidor;
const llamar = async (ruta, body) => {
  const r = await fetch(`http://localhost:${servidor.address().port}/${ruta}`, body && {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  return { status: r.status, data: await r.json() };
};
before(async () => {
  const app = express().use(express.json()).use(require("../routes/generadorOc"));
  servidor = app.listen(0);
  await new Promise((ok) => servidor.once("listening", ok));
});
after(() => { servidor.close(); Module._load = cargar; });
beforeEach(() => { filas = [fila(1)]; contactos = [{ idContacto: 7 }]; });

const enCola = async () => (await llamar("cola")).data;

test("lo que el SP llama rechazada queda en revisión, o pendiente si falta validar", async () => {
  filas.push(fila(2, { porValidar: true }));
  const cola = await enCola();
  assert.deepEqual(cola.map((f) => f.estado), ["en_revision", "pendiente"]);
  assert.equal(cola[0].motivoNoForzar, null);
  assert.equal(cola[0].createdAt, "2026-12-28T15:00:00.000Z");
});

test("las incongruencias de moneda y la falta de correlativo no se pueden forzar", async () => {
  const motivo = { observacionForzamiento: "ok" };
  filas = [
    fila(1, { ...motivo, okMoneda: false }),
    fila(2, { ...motivo, cantidadMonedas: 2 }),
    fila(3, { ...motivo, correlativo: -1 }),
    fila(4, { ...motivo, okMoneda: false, archivo: "" }), // sin adjunto: sí se puede
  ];
  const cola = await enCola();
  assert.match(cola[0].motivoNoForzar, /moneda/);
  assert.match(cola[1].motivoNoForzar, /moneda/);
  assert.match(cola[2].motivoNoForzar, /correlativo/);
  for (const idSc of [1, 2, 3]) assert.equal((await llamar("reinsertarPuro", { idSc })).status, 409);
  assert.equal((await llamar("reinsertarPuro", { idSc: 4 })).status, 200);
});

test("forzar exige un motivo de 1 a 200 caracteres y lo guarda", async () => {
  assert.equal((await llamar("reinsertarPuro", { idSc: 1 })).status, 409);
  for (const observacionForzamiento of [undefined, "   ", "x".repeat(201)])
    assert.equal((await llamar("actualizarObservacionForzamiento", { idSc: 1, observacionForzamiento })).status, 400);
  const largo = "x".repeat(200);
  assert.equal((await llamar("actualizarObservacionForzamiento", { idSc: 1, observacionForzamiento: largo })).status, 200);
  assert.equal((await llamar("reinsertarPuro", { idSc: 1 })).status, 200);
  assert.deepEqual([filas[0].observacionForzamiento, filas[0].usuarioAutorizador, filas[0].okParaOC], [largo, "ana@qa.cl", true]);
});

test("sin contacto en Fin700 no se fuerza", async () => {
  filas[0].observacionForzamiento = "ok";
  contactos = [];
  assert.equal((await llamar("reinsertarPuro", { idSc: 1 })).status, 409);
});

test("el rechazo definitivo conserva la fila, también sin correlativo", async () => {
  filas = [fila(1, { correlativo: -1 })];
  assert.equal((await llamar("eliminarRechazada", { idSc: 1 })).status, 200);
  assert.equal(filas[0].eliminado, true);
  assert.deepEqual(await enCola(), []);
  assert.equal((await llamar("eliminarDeLista", { idSc: 1 })).status, 409); // ya no se puede borrar
  assert.equal(filas.length, 1);
});

test("eliminar de la lista borra todas las filas del pedido y ninguna de otros", async () => {
  filas = [fila(1), fila(2, { nroPedido: 1001 }), fila(3)];
  assert.equal((await llamar("eliminarDeLista", { idSc: 1 })).status, 200);
  assert.deepEqual(filas.map((f) => f.id), [3]);
});

test("no se rechaza ni se elimina un pedido listo para el robot", async () => {
  filas = [fila(1, { okParaOC: true })];
  assert.equal((await llamar("eliminarRechazada", { idSc: 1 })).status, 409);
  assert.equal((await llamar("eliminarDeLista", { idSc: 1 })).status, 409);
  assert.equal(filas.length, 1);
});
