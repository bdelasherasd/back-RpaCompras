// Pruebas de la planilla de Combustibles, del chequeo automático y de las cabeceras de seguridad.
// Usan una base simulada y no abren el robot. Ejecutar en back: node --test
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const Module = require("node:module");
const XLSX = require("xlsx");
const cron = require("node-cron");
const net = require("node:net");

const cargadas = [];
const tareas = []; // todas las programaciones creadas con node-cron
const programadas = []; // sus horarios
let ejecutar; // lo que corre la última programación
let fallaFin700 = false;
let hayPedidos = false;
let navegadoresCerrados = 0;
let horarioPantalla = null; // el que muestra "Configurar Chequeo Automático"
const modeloHorario = {
  destroy: async () => { horarioPantalla = null; },
  create: async (fila) => { horarioPantalla = fila; },
};
// Tabla de tareas simulada, con un registro antiguo de otro nombre.
let tabla = [{ idTask: 1, aplicacion: "RpaPedidos", taskdata: '{"dia":"1","hora":"07","minuto":"00","nroPedido":0}' }];
let fallaTabla = false;
const modeloTask = {
  findAll: async () => [...tabla],
  create: async (item) => {
    if (fallaTabla) throw new Error("sin base");
    const nueva = { ...item, idTask: Math.max(0, ...tabla.map((t) => t.idTask)) + 1 };
    tabla = [...tabla, nueva];
    return nueva;
  },
  destroy: async ({ where }) => {
    tabla = tabla.filter((t) => t.aplicacion !== where.aplicacion);
  },
};
const sequelize = {
  QueryTypes: { SELECT: "SELECT" },
  // Si algo falla dentro de la transacción, las tablas vuelven a como estaban.
  transaction: async (trabajo) => {
    const copia = [tabla, horarioPantalla];
    if (!trabajo) return { commit: async () => {}, rollback: async () => {} };
    try {
      return await trabajo({});
    } catch (error) {
      [tabla, horarioPantalla] = copia;
      throw error;
    }
  },
  query: async (sql) => {
    if (fallaFin700) throw new Error("Fin700 no responde");
    if (hayPedidos && /ProcesoCompraCab/.test(sql)) return [[{ EmpId: 1, NumPedido: 7, ListaPrecios: 1 }]];
    if (hayPedidos && /from rpaPedidos/.test(sql)) return [[]];
    return [{ Perid: 9 }]; // Fin700: todo existe
  },
};
const pasar = (req, res, next) => next();
const falsos = {
  "../models/sequelizeConnection": sequelize,
  "../models/sequelizeFin700": sequelize,
  "../models/rpaPedidos": {},
  "../models/rpaHorario": modeloHorario,
  "../models/task": modeloTask,
  "./models/sequelizeConnection": sequelize,
  "./models/sequelizeFin700": sequelize,
  "./models/task": modeloTask,
  "../models/rpaCombustibles": { findOne: async () => null, create: async (fila) => cargadas.push(fila) },
  "../middleware/showLog": () => {},
  "../middleware/sesion": { permiso: () => pasar },
  "./middleware/sesion": { exigirSesion: pasar },
  "./routes/usuario": pasar,
  "./routes/aplicacion": pasar,
  "./routes/privilegio": pasar,
  "./routes/rpaOrdenCompra": pasar,
  "./routes/generadorOC": pasar,
  "@google/genai": { GoogleGenAI: class {}, Type: {} },
  playwright: {
    chromium: {
      launch: async () => ({
        newPage: async () => ({ goto: async () => { throw new Error("Fin700 no abre"); } }),
        close: async () => { navegadoresCerrados++; },
      }),
    },
  },
  "node-cron": {
    schedule: (...args) => {
      const tarea = cron.schedule(...args);
      tareas.push(tarea);
      programadas.push(args[0]);
      ejecutar = args[1];
      return tarea;
    },
  },
};
const cargar = Module._load;
Module._load = function (nombre, ...resto) {
  return falsos[nombre] ?? cargar.call(this, nombre, ...resto);
};

// Arranca el main.js real en un puerto libre.
process.env.PORT = "0";
const servidores = [];
const escuchar = net.Server.prototype.listen;
net.Server.prototype.listen = function (...args) {
  servidores.push(this);
  return escuchar.apply(this, args);
};
let base;
const iniciarServidor = async () => {
  delete require.cache[require.resolve("../main")];
  const intervalo = global.setInterval;
  global.setInterval = () => {}; // el validador de pedidos no corre en la prueba
  require("../main");
  global.setInterval = intervalo;
  const servidor = servidores.at(-1);
  if (!servidor.listening) await new Promise((ok) => servidor.once("listening", ok));
  await new Promise((ok) => setTimeout(ok, 50)); // carga de las tareas guardadas
  base = `http://localhost:${servidor.address().port}`;
};
// Al reiniciar, el proceso anterior termina con todas sus programaciones.
const reiniciarServidor = async () => {
  tareas.splice(0).forEach((t) => t.destroy());
  await iniciarServidor();
};
before(iniciarServidor);
after(() => {
  tareas.forEach((t) => t.destroy());
  servidores.forEach((s) => s.close());
});

const fila = {
  "Fecha ingreso": 46000, Factura: 1, GD: 1, Empresa: "Demo", "N° Empresa": 3, "Fecha proceso": 46000,
  "Centro consumo": "0101", "RUT proveedor": "76.123.456-7", Contacto: "Ana", Glosa: "Diesel",
  "N° solicitud (ID Forms)": 55, Solicitante: "Ana", Aprobador: "Leo", "Forma Pago\n(Numero de cod)": 2,
  "Tipo proyecto": 1, "N° proyecto": 12, "Tipo documento": 33, "Número documento": 1, "Código producto": "1",
  "Cantidad Comprar": 5, Bodega: 7, "Precio unitario neto ($/L)": 900, "Código IE": 4, "% IE real": 1, "N° OC": 0,
};
const mala = { ...fila, Bodega: "" };

const subir = async (contenido) => {
  const form = new FormData();
  if (contenido) form.append("file", new File([contenido], "planilla.xlsx"));
  const res = await fetch(`${base}/cargaCombustibles/upload`, { method: "POST", body: form });
  return res.json();
};
// Encabezados en la fila 2 y datos desde la fila 3, como la plantilla.
const planilla = (filas) => {
  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, XLSX.utils.json_to_sheet(filas, { origin: "A2" }), "BD");
  return XLSX.write(libro, { type: "buffer", bookType: "xlsx" });
};
const filasConError = (respuesta) => respuesta.errores.map((e) => e.row);

test("la primera fila de datos se valida y no se carga si tiene errores", async () => {
  const respuesta = await subir(planilla([mala, fila]));
  assert.equal(respuesta.ok, false);
  assert.deepEqual(filasConError(respuesta), [3]);
  assert.equal(cargadas.length, 0);
});

test("el error indica la fila real del Excel", async () => {
  assert.deepEqual(filasConError(await subir(planilla([fila, mala]))), [4]);
});

test("el error indica la fila real aunque haya una fila vacía antes", async () => {
  assert.deepEqual(filasConError(await subir(planilla([fila, {}, mala]))), [5]);
});

test("un archivo ilegible no muestra los errores de la carga anterior", async () => {
  for (const contenido of [Buffer.from("PK\x03\x04 dañado"), null]) {
    assert.ok((await subir(planilla([fila, mala]))).errores.length > 0);
    const respuesta = await subir(contenido);
    assert.equal(respuesta.ok, false);
    assert.deepEqual(respuesta.errores, []);
  }
});

const agendar = (frecuencia, horario) =>
  fetch(`${base}/rpaPedidos/agendaCron`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nroPedido: 0, frecuencia, horario }),
  });
const activas = () => tareas.filter((t) => t.getStatus() !== "stopped");

test("al guardar un horario solo queda activo el último", async () => {
  await agendar("LUNES", "08:00");
  await agendar("MARTES", "09:15");
  assert.equal(tareas.length, 2);
  assert.deepEqual(activas(), [tareas[1]]);
});

test("un horario que falla no apaga el que estaba activo", async () => {
  const antes = activas();
  assert.equal((await agendar("LUNES", "99:00")).status, 500);
  assert.deepEqual(activas(), antes);
  assert.equal(horarioPantalla.horario, "09:15"); // la pantalla sigue mostrando el activo
});

test("el miércoles se puede programar como lo envía la pantalla", async () => {
  assert.equal((await agendar("MIERCOLES", "10:30")).status, 200);
  assert.equal(activas().length, 1);
});

test("al reiniciar queda activo solo el último horario guardado", async () => {
  // Sobras de un guardado anterior, además del registro antiguo.
  tabla.splice(1, 0, { ...tabla.at(-1), idTask: 1.5, taskdata: '{"dia":"5","hora":"23","minuto":"45","nroPedido":0}' });
  await reiniciarServidor();
  assert.equal(activas().length, 1);
  assert.equal(programadas.at(-1), "30 10 * * 3"); // miércoles 10:30

  await agendar("JUEVES", "11:00"); // el cargado al iniciar también se detiene
  assert.deepEqual(activas(), [tareas.at(-1)]);
  assert.equal(tabla.filter((t) => t.aplicacion === "APIPedidos").length, 1);
});

test("si el horario no se puede guardar, avisa y sigue el anterior", async () => {
  const antes = activas();
  fallaTabla = true;
  assert.equal((await agendar("VIERNES", "12:00")).status, 500);
  fallaTabla = false;
  assert.deepEqual(activas(), antes);
  assert.equal(horarioPantalla.horario, "11:00");
});

test("si el robot falla en el horario cargado al iniciar, node-cron recibe el error", async () => {
  await reiniciarServidor();
  fallaFin700 = true;
  await assert.rejects(async () => ejecutar(), /Fin700 no responde/); // sin esto se caería el servidor
  fallaFin700 = false;
});

test("si Fin700 no responde, el robot queda libre para la próxima vez", async () => {
  const trabajando = async () => (await (await fetch(`${base}/rpaPedidos/estadoRobot`)).json()).trabajando;
  fallaFin700 = true; // falla la consulta de pedidos
  assert.equal((await fetch(`${base}/rpaPedidos/pedidos/0`)).status, 500);
  fallaFin700 = false;
  assert.equal(await trabajando(), false);

  hayPedidos = true; // falla al abrir la página
  assert.equal((await fetch(`${base}/rpaPedidos/pedidos/0`)).status, 500);
  hayPedidos = false;
  assert.equal(await trabajando(), false);
  assert.equal(navegadoresCerrados, 1);
});

test("las respuestas llevan las cabeceras de seguridad", async () => {
  const { headers } = await fetch(`${base}/rpaPedidos/estadoRobot`);
  assert.match(headers.get("content-security-policy"), /script-src 'self'.*frame-ancestors 'self'/);
  assert.equal(headers.get("x-content-type-options"), "nosniff");
  assert.equal(headers.get("x-frame-options"), "SAMEORIGIN");
  assert.equal(headers.get("referrer-policy"), "same-origin");
  assert.equal(headers.get("x-powered-by"), null);
});
