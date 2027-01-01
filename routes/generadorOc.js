var express = require("express");
var router = express.Router({ mergeParams: true });
var cors = require("cors");
const multer = require("multer");
const path = require("path");
var rpaPedidos = require("../models/rpaPedidos");
const showLog = require("../middleware/showLog");
const { permiso } = require("../middleware/sesion");
const XLSX = require("xlsx");
const fs = require("fs");
const { Op } = require("sequelize");
const { ok } = require("assert");
const sequelizeFin700 = require("../models/sequelizeFin700");
const sequelize = require("../models/sequelizeConnection");
const { getCantidadMonedas } = require("./rpaPedidos");

require("dotenv").config({ path: "variables.env" });

var urlcliente = process.env.URLCLIENTE;
var timeZone = process.env.TIMEZONE;

const permisos = {
    origin: "*",
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
};

router.options("*", async function (req, res) {
    showLog(req, res);
    res.set("Access-Control-Allow-Origin", permisos.origin);
    res.set("Access-Control-Allow-Methods", permisos.methods);
    res.set("Access-Control-Allow-Headers", permisos.allowedHeaders);
    res.send();
});

const storage = multer.diskStorage({
    destination: "./uploads",
    filename: (_, file, cb) =>
        cb(null, Date.now() + path.extname(file.originalname)),
});
const upload = multer({ storage });

// Motivo por el que una SC en revisión no se puede forzar, o null si se puede.
// Solo se fuerza cuando Fin700 tiene los datos para hacer la OC y lo que falla es
// la cotización (no coincide o no viene). Las incongruencias de moneda nunca se
// fuerzan. "p" es una fila de rpaPedidos.
const motivoNoForzar = (p) => {
    if (p.eliminado) return "El pedido fue rechazado definitivamente";
    if (p.NroOc) return "El pedido ya tiene una OC";
    if (p.porValidar) return "El robot aún está validando el pedido";
    if (p.okParaOC) return "El pedido ya está listo para generar la OC";
    if (p.correlativo == -1) return "No hay correlativo en Fin700. Cuando esté habilitado, elimine el pedido de la lista para que se valide de nuevo";
    if (p.cantidadMonedas > 1) return "El pedido tiene más de una moneda en Fin700. Cuando hay incongruencias de moneda no se puede forzar";
    // Sin adjunto no hay moneda que comparar: eso no es una incongruencia.
    if (!p.okMoneda && String(p.archivo ?? "").trim()) return "La moneda de la cotización no coincide con la de Fin700. Cuando hay incongruencias de moneda no se puede forzar";
    if (!String(p.rutPedido ?? "").trim()) return "Falta el RUT del proveedor en Fin700";
    if (!(p.totalPedido > 0)) return "Falta el monto en Fin700";
    if (!String(p.monedaPedido ?? "").trim()) return "Falta la moneda en Fin700";
    if (p.okRut && p.okTotal && p.okMoneda) return "La cotización coincide con Fin700, no hay nada que forzar";
    return null;
};

// Contactos comerciales del proveedor en Fin700.
const getContactos = async (rutProveedor) => {
    let rut = rutProveedor;
    // agregar ceros a la izquierda hasta que rut sea largo 12
    while (rut.length < 12) {
        rut = '0' + rut;
    }
    const sql = `select c.entconid idContacto, rtrim(ltrim(rtrim(c.EntConNombres) + ' ' + rtrim(c.EntConApePaterno) + ' ' + rtrim(c.EntConApeMaterno))) as nombre , '' cargo
                 from GlbT_Entidad e
                 join GlbT_EntidadContacto c on e.entid = c.pentid
                where e.entrut = :rut`;
    return sequelize.query(sql, { type: sequelize.QueryTypes.SELECT, replacements: { rut } });
};

// Agrega "forzadaPor" (usuario que autorizó) a las filas de los SP de historial y
// OCs de hoy, que no lo entregan.
const agregarForzadaPor = async (filas) => {
    if (filas.length === 0) return filas;
    const sql = `select id, usuarioAutorizador from rpaPedidos
                 where isnull(usuarioAutorizador, '') <> ''`;
    const forzadas = await sequelize.query(sql, { type: sequelize.QueryTypes.SELECT });
    const usuarioPorId = {};
    forzadas.forEach((f) => {
        usuarioPorId[f.id] = f.usuarioAutorizador;
    });
    filas.forEach((e) => {
        e.forzadaPor = usuarioPorId[e.id] ?? null;
    });
    return filas;
};

router.get("/cola", cors(), permiso("ejecutor-rpa"), async function (req, res) {
    showLog(req, res);
    try {
        sql = `exec pRpaGetPedidosColaVO2 ''`
        const cola = await sequelize.query(sql, { type: sequelize.QueryTypes.SELECT });

        // Datos de la validación del robot que la grilla necesita y el SP no entrega:
        // porValidar (aún no se chequea), okRut, okTotal, okMoneda, monedaPedido
        // (moneda en Fin700) e iaMoneda (moneda leída del documento).
        // Además: forzadaPor (usuario que forzó la carga), motivoNoForzar y createdAt
        // (cuándo entró a la app).
        // El id de la cola es el id de rpaPedidos (mismo criterio que /ScPorId).
        const ids = cola
            .map((e) => parseInt(String(e.id).split("-")[0]))
            .filter((id) => !isNaN(id));
        if (ids.length > 0) {
            sql = `select id, porValidar, okRut, okTotal, okMoneda, monedaPedido, iaMoneda,
                          okParaOC, correlativo, cantidadMonedas, rutPedido, totalPedido,
                          NroOc, eliminado, usuarioAutorizador, archivo, createdAt
                   from rpaPedidos where id in (${ids.join(",")})`;
            const validaciones = await sequelize.query(sql, { type: sequelize.QueryTypes.SELECT });
            const validacionPorId = {};
            validaciones.forEach((v) => {
                validacionPorId[v.id] = v;
            });
            cola.forEach((e) => {
                const v = validacionPorId[parseInt(String(e.id).split("-")[0])] || {};
                // Si el SP todavía entrega la SC como "pendiente", se mantiene pendiente
                // aunque el robot la haya validado justo entre ambas consultas. Así la
                // fila no mezcla datos antiguos del SP (sin RUT ni OCR) con la
                // validación nueva; se completa en la siguiente actualización.
                e.porValidar = Boolean(v.porValidar) || e.estado === "pendiente";
                e.okRut = v.okRut;
                e.okTotal = v.okTotal;
                e.okMoneda = v.okMoneda;
                e.monedaPedido = v.monedaPedido;
                e.iaMoneda = v.iaMoneda;
                e.forzadaPor = v.usuarioAutorizador || null;
                e.motivoNoForzar = motivoNoForzar(v);
                // El SP calcula el estado solo con la cotización: una SC forzada
                // seguiría "rechazada" aunque ya esté lista para el robot.
                if (e.forzadaPor && v.okParaOC) e.estado = "lista";
                // Lo que el SP llama "rechazada" lo decide el usuario: queda en revisión.
                if (e.estado === "rechazada") e.estado = e.porValidar ? "pendiente" : "en_revision";
                e.createdAt = v.createdAt;
            });
        }

        res.status(200).send(cola);
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
}
);

router.get("/listVisadores", cors(), permiso("ejecutor-rpa", "combustibles"), async function (req, res) {
    showLog(req, res);
    try {
        sql = `select * from rpaVisadores`
        const visadores = await sequelize.query(sql, { type: sequelize.QueryTypes.SELECT });
        res.status(200).send(visadores);
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
}
);

router.get("/combustibles/planilla", cors(), permiso("combustibles"), async function (req, res) {
    showLog(req, res);
    try {
        // correlativo: número de la OC en Fin700 (nroOc es su id interno)
        sql = `select top 3000 c.*, o.CorrLogtNum as correlativo
               from rpaCombustibles c
               left join adqt_occab o on o.occabid = c.nroOc
               order by c.id desc`
        const combustibles = await sequelize.query(sql, { type: sequelize.QueryTypes.SELECT });
        res.status(200).send(combustibles);
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
}
);


router.get("/historial", cors(), permiso("historial-sc", "ejecutor-rpa"), async function (req, res) {
    showLog(req, res);
    try {
        sql = `exec pRpaGetPedidosHistorialVO2 ''`
        const historial = await sequelize.query(sql, { type: sequelize.QueryTypes.SELECT });
        res.status(200).send(await agregarForzadaPor(historial));
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
}
);

router.get("/countHistorial", cors(), permiso("historial-sc", "ejecutor-rpa"), async function (req, res) {
    showLog(req, res);
    try {
        sql = `select count(*) as count from rpaPedidos`
        const historial = await sequelize.query(sql, { type: sequelize.QueryTypes.SELECT });
        res.status(200).send(historial);
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
}
);

router.get("/countOcsHoy", cors(), permiso("ocs-hoy", "ejecutor-rpa"), async function (req, res) {
    showLog(req, res);
    try {
        sql = `select count(*) as count from rpaPedidos where isnull(nroOc,0) <> 0`
        const historial = await sequelize.query(sql, { type: sequelize.QueryTypes.SELECT });
        res.status(200).send(historial);
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
}
);



router.get("/ocsHoy", cors(), permiso("ocs-hoy", "ejecutor-rpa"), async function (req, res) {
    showLog(req, res);
    try {
        sql = `exec pRpaGetPedidosOcsHoyVO2 ''`
        const historial = await sequelize.query(sql, { type: sequelize.QueryTypes.SELECT });
        res.status(200).send(await agregarForzadaPor(historial));
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
}
);

router.get("/combustibles/ocsHoy", cors(), permiso("ocs-hoy-combustibles", "combustibles"), async function (req, res) {
    showLog(req, res);
    try {
        sql = `exec pRpaGetPedidosCombustiblesOcsHoy ''`
        const historial = await sequelize.query(sql, { type: sequelize.QueryTypes.SELECT });
        res.status(200).send(historial);
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
}
);

router.get("/ScPorId/:id", cors(), permiso("ejecutor-rpa"), async function (req, res) {
    showLog(req, res);
    try {
        const { id } = req.params;
        sql = `execute pRpaGetPedido :id, ''`
        const pedido = await sequelize.query(sql, {
            type: sequelize.QueryTypes.SELECT,
            replacements: { id: parseInt(id) || 0 },
        });
        pedido[0].contactos = []
        if (pedido && pedido.length > 0 && pedido[0].rutErp) {
            pedido[0].contactos = await getContactos(pedido[0].rutErp);
        }
        res.status(200).send({ data: pedido[0] });
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
}
);

router.get("/horario", cors(), permiso("ejecutor-rpa", "combustibles"), async function (req, res) {
    showLog(req, res);
    try {
        sql = `select * from rpaHorario`
        const horario = await sequelize.query(sql, { type: sequelize.QueryTypes.SELECT });
        res.status(200).send({ data: horario });
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
}
);


router.post("/actualizarVisador", cors(), permiso("ejecutor-rpa", "combustibles"), async function (req, res) {
    showLog(req, res);
    try {
        const { idVisador } = req.body;
        const sql = `
        begin transaction;
        update rpaVisadores set visador = 0;
        update rpaVisadores set visador = 1 where idVisador = :idVisador;
        commit;`;
        await sequelize.query(sql, { type: sequelize.QueryTypes.UPDATE, replacements: { idVisador } });
        res.status(200).send({ ok: true });
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
});

router.post("/actualizarEstadoRevision", cors(), permiso("ejecutor-rpa"), async function (req, res) {
    showLog(req, res);
    try {
        const { idSc, enRevision } = req.body;
        const sql = `
        begin transaction;
        update rpaPedidos set enRevision = :enRevision where id = :idSc;
        commit;`;
        await sequelize.query(sql, { type: sequelize.QueryTypes.UPDATE, replacements: { idSc, enRevision } });
        res.status(200).send({ ok: true });
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
});

router.post("/actualizarObservacionForzamiento", cors(), permiso("ejecutor-rpa"), async function (req, res) {
    showLog(req, res);
    try {
        const { idSc } = req.body;
        const observacionForzamiento = String(req.body.observacionForzamiento ?? "").trim();
        if (!observacionForzamiento || observacionForzamiento.length > 200) {
            return res.status(400).send({
                ok: false,
                error: "El motivo es obligatorio y admite máximo 200 caracteres",
            });
        }
        const sql = `
        begin transaction;
        update rpaPedidos set observacionForzamiento = :observacionForzamiento where id = :idSc;
        commit;`;
        await sequelize.query(sql, { type: sequelize.QueryTypes.UPDATE, replacements: { idSc, observacionForzamiento } });
        res.status(200).send({ ok: true });
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
});

// Solo se rechaza o se quita lo que está en revisión: el robot no lo está validando
// ni lo tiene listo para hacer la OC.
const enRevision = { NroOc: 0, okParaOC: false, porValidar: false };
const errorNoEnRevision = "El pedido ya no está en revisión. Actualice la tabla.";

// Rechazo definitivo: la fila se conserva con eliminado = 1, así queda en el
// historial y el robot no la vuelve a traer (getPedidos omite las que ya existen).
router.post("/eliminarRechazada", cors(), permiso("ejecutor-rpa"), async function (req, res) {
    showLog(req, res);
    try {
        const { idSc } = req.body;
        const [rechazadas] = await rpaPedidos.update(
            { eliminado: true },
            { where: { id: Number(idSc) || 0, ...enRevision } }
        );
        if (rechazadas === 0) {
            return res.status(409).send({ ok: false, error: errorNoEnRevision });
        }
        res.status(200).send({ ok: true });
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
});

// Quita el pedido de la lista sin rechazarlo: se borran sus filas (una por
// documento) y, si sigue asignado al RPA, getPedidos lo vuelve a traer y validar.
router.post("/eliminarDeLista", cors(), permiso("ejecutor-rpa"), async function (req, res) {
    showLog(req, res);
    try {
        const { idSc } = req.body;
        const pedido = await rpaPedidos.findByPk(Number(idSc) || 0);
        const borradas = pedido && !pedido.eliminado
            ? await rpaPedidos.destroy({
                where: {
                    empId: pedido.empId,
                    nroPedido: pedido.nroPedido,
                    eliminado: { [Op.or]: [null, false] },
                    ...enRevision,
                },
            })
            : 0;
        if (borradas === 0) {
            return res.status(409).send({ ok: false, error: errorNoEnRevision });
        }
        res.status(200).send({ ok: true });
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
});

router.post("/reinsertar", cors(), permiso("ejecutor-rpa"), async function (req, res) {
    showLog(req, res);
    try {
        const { idSc, idContacto } = req.body;
        const id = idSc;
        const sql = `UPDATE rpaPedidos SET EntConId = :idContacto, okParaOc=1 WHERE id = :id;`;
        await sequelize.query(sql, {
            type: sequelize.QueryTypes.UPDATE,
            replacements: { idContacto, id },
        });
        res.status(200).send({ ok: true });
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
});


// Forzar la carga de una SC en revisión: la OC se hace con los datos de Fin700.
// idContacto solo es obligatorio si el proveedor tiene varios contactos.
router.post("/reinsertarPuro", cors(), permiso("ejecutor-rpa"), async function (req, res) {
    showLog(req, res);
    try {
        const { idSc, idContacto } = req.body;
        const id = Number(idSc);
        // Quien autoriza es siempre el usuario de la sesión, no lo que envíe el navegador.
        const autorizador = req.session.usuario.email;

        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).send({
                ok: false,
                error: "idSc debe ser un entero positivo",
            });
        }

        const pedido = await rpaPedidos.findByPk(id);
        if (!pedido) {
            return res.status(404).send({ ok: false, error: "El pedido no existe" });
        }
        let motivo = motivoNoForzar(pedido);
        // Las SC sin adjunto no guardan cantidadMonedas: se consulta en Fin700.
        if (!motivo && (await getCantidadMonedas(pedido)) !== 1) {
            motivo = "El pedido debe tener una sola moneda en Fin700. Cuando hay incongruencias de moneda no se puede forzar";
        }
        if (!motivo && !String(pedido.observacionForzamiento ?? "").trim()) {
            motivo = "Falta el motivo para forzar la carga";
        }
        if (motivo) {
            return res.status(409).send({ ok: false, error: motivo });
        }

        const cambios = { okParaOC: true, usuarioAutorizador: autorizador };
        const contactos = await getContactos(pedido.rutPedido);
        if (contactos.length === 0) {
            return res.status(409).send({
                ok: false,
                error: "Fin700 necesita un contacto del proveedor para generar la OC",
            });
        }
        if (contactos.length > 1) {
            if (!contactos.some((c) => c.idContacto == idContacto)) {
                return res.status(400).send({
                    ok: false,
                    error: "El proveedor tiene varios contactos: hay que elegir uno",
                });
            }
            cambios.EntConId = idContacto;
        }

        // Se repiten las condiciones por si el robot cambió la SC entre medio.
        const [actualizadas] = await rpaPedidos.update(cambios, {
            where: { id, NroOc: 0, porValidar: false, okParaOC: pedido.okParaOC, eliminado: pedido.eliminado },
        });
        if (actualizadas === 0) {
            return res.status(409).send({
                ok: false,
                error: "El pedido cambió mientras se forzaba. Actualice la tabla.",
            });
        }

        return res.status(200).send({ ok: true });
    } catch (error) {
        return res.status(500).send({ error: error.message, ok: false });
    }
});

module.exports = router;
