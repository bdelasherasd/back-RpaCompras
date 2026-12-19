var express = require("express");
var router = express.Router({ mergeParams: true });
var cors = require("cors");
const multer = require("multer");
const path = require("path");
var rpaPedidos = require("../models/rpaPedidos");
const showLog = require("../middleware/showLog");
const XLSX = require("xlsx");
const fs = require("fs");
const { ok } = require("assert");
const sequelizeFin700 = require("../models/sequelizeFin700");
const sequelize = require("../models/sequelizeConnection");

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

router.get("/cola", cors(), async function (req, res) {
    showLog(req, res);
    try {
        sql = `exec pRpaGetPedidosColaVO2 ''`
        const cola = await sequelize.query(sql, { type: sequelize.QueryTypes.SELECT });

        // Datos de la validación del robot que la grilla necesita y el SP no entrega:
        // porValidar (aún no se chequea), okRut, okTotal, okMoneda, monedaPedido
        // (moneda en Fin700) e iaMoneda (moneda leída del documento).
        // El id de la cola es el id de rpaPedidos (mismo criterio que /ScPorId).
        const ids = cola
            .map((e) => parseInt(String(e.id).split("-")[0]))
            .filter((id) => !isNaN(id));
        if (ids.length > 0) {
            sql = `select id, porValidar, okRut, okTotal, okMoneda, monedaPedido, iaMoneda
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
            });
        }

        res.status(200).send(cola);
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
}
);

router.get("/listVisadores", cors(), async function (req, res) {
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

router.get("/combustibles/planilla", cors(), async function (req, res) {
    showLog(req, res);
    try {
        sql = `select top 3000 * from rpaCombustibles order by id desc`
        const combustibles = await sequelize.query(sql, { type: sequelize.QueryTypes.SELECT });
        res.status(200).send(combustibles);
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
}
);


router.get("/historial", cors(), async function (req, res) {
    showLog(req, res);
    try {
        sql = `exec pRpaGetPedidosHistorialVO2 ''`
        const historial = await sequelize.query(sql, { type: sequelize.QueryTypes.SELECT });
        res.status(200).send(historial);
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
}
);

router.get("/countHistorial", cors(), async function (req, res) {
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

router.get("/countOcsHoy", cors(), async function (req, res) {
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



router.get("/ocsHoy", cors(), async function (req, res) {
    showLog(req, res);
    try {
        sql = `exec pRpaGetPedidosOcsHoyVO2 ''`
        const historial = await sequelize.query(sql, { type: sequelize.QueryTypes.SELECT });
        res.status(200).send(historial);
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
}
);

router.get("/combustibles/ocsHoy", cors(), async function (req, res) {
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

router.get("/ScPorId/:id", cors(), async function (req, res) {
    showLog(req, res);
    try {
        const { id } = req.params;
        sql = `execute pRpaGetPedido ${id.split("-")[0]}, ''`
        const pedido = await sequelize.query(sql, { type: sequelize.QueryTypes.SELECT });
        pedido[0].contactos = []
        if (pedido && pedido.length > 0 && pedido[0].rutErp) {
            let rut = pedido[0].rutErp;
            // agregar ceros a la izquierda hasta que rut sea largo 12
            while (rut.length < 12) {
                rut = '0' + rut;
            }
            SQL = `select c.entconid idContacto, rtrim(ltrim(rtrim(c.EntConNombres) + ' ' + rtrim(c.EntConApePaterno) + ' ' + rtrim(c.EntConApeMaterno))) as nombre , '' cargo
                 from GlbT_Entidad e
                 join GlbT_EntidadContacto c on e.entid = c.pentid
                where e.entrut = '${rut}'`;
            const contactos = await sequelize.query(SQL, { type: sequelize.QueryTypes.SELECT });
            pedido[0].contactos = contactos;
        }
        res.status(200).send({ data: pedido[0] });
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
}
);

router.get("/horario", cors(), async function (req, res) {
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


router.post("/actualizarVisador", cors(), async function (req, res) {
    showLog(req, res);
    try {
        const { idVisador } = req.body;
        const sql = `
        begin transaction;
        update rpaVisadores set visador = 0;
        update rpaVisadores set visador = 1 where idVisador = ${idVisador};
        commit;`;
        await sequelize.query(sql, { type: sequelize.QueryTypes.UPDATE });
        res.status(200).send({ ok: true });
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
});

router.post("/eliminarRechazada", cors(), async function (req, res) {
    showLog(req, res);
    try {
        const { idSc } = req.body;

        const pedido = await rpaPedidos.findByPk(idSc);
        if (pedido) {
            if (pedido.correlativo == -1) {
                await rpaPedidos.destroy({ where: { id: idSc } });
            } else {
                await rpaPedidos.update({ eliminado: 1 }, { where: { id: idSc } });
            }
        }
        res.status(200).send({ ok: true });

    }
    catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
});

router.post("/reinsertar", cors(), async function (req, res) {
    showLog(req, res);
    try {
        const { idSc, idContacto } = req.body;
        const id = idSc;
        const sql = `UPDATE rpaPedidos SET EntConId = ${idContacto}, okParaOc=1 WHERE id = ${id};`;
        await sequelize.query(sql, { type: sequelize.QueryTypes.UPDATE });
        res.status(200).send({ ok: true });
    } catch (error) {
        res.status(500).send({ error: error.message, ok: false });
    }
});


module.exports = router;
