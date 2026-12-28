var express = require("express");
var router = express.Router({ mergeParams: true });
var cors = require("cors");
var usuario = require("../models/usuario");

var sequelize = require("../models/sequelizeConnection");
const showLog = require("../middleware/showLog");
const { soloAdmin } = require("../middleware/sesion");
const bcrypt = require("bcrypt");
const crypto = require("crypto");
var nodemailer = require("nodemailer");
const CryptoJS = require("crypto-js");
const { error } = require("selenium-webdriver");

require("dotenv").config({ path: "variables.env" });

var urlcliente = process.env.URLCLIENTE;

var timezone = process.env.TIMEZONE;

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

//lee todos los usuarios
router.get("/listUsers", cors(), soloAdmin, async function (req, res) {
  showLog(req, res);
  let sql = "";
  sql += "select idUsuario, nombre, username, email, idBuk, idArea, idVendedor from usuarios";
  try {
    let data = await sequelize.query(sql);
    data = data[0];
    //res.status(200).json({data})
    res.send(data);
  } catch (error) {
    console.log(error.message);
  }
});

router.get("/getUser/:id", cors(), soloAdmin, async function (req, res) {
  showLog(req, res);
  let id = req.params.id;
  let sql = "";
  sql += "select idUsuario, nombre, username, email, idBuk, idArea, idVendedor from usuarios where idUsuario=:id";
  try {
    let data = await sequelize.query(sql, { replacements: { id } });
    data = data[0];
    if (data.length > 0) {
      data = data[0];
    } else {
      data = { error: "Usuario no encontrado" };
    }
    res.send(data);
  } catch (error) {
    console.log(error.message);
  }
});

router.get("/getUserByMail/:email", cors(), soloAdmin, async function (req, res) {
  showLog(req, res);
  let email = req.params.email;
  let sql = "";
  sql += "select idUsuario, nombre, username, email, idBuk, idArea, idVendedor from usuarios where email=:email";
  try {
    let data = await sequelize.query(sql, { replacements: { email } });
    data = data[0];
    if (data.length > 0) {
      data = data[0];
    } else {
      data = { error: "Usuario no encontrado" };
    }
    res.send(data);
  } catch (error) {
    console.log(error.message);
  }
});


router.get("/getidFirstUser", cors(), soloAdmin, async function (req, res) {
  showLog(req, res);
  let id = req.params.id;
  let sql = "";
  sql += "select min(idUsuario) idUsuario from usuarios";
  try {
    let data = await sequelize.query(sql);
    data = data[0];
    if (data.length > 0) {
      data = data[0];
    } else {
      data = { error: "Usuario no encontrado" };
    }
    res.send(data);
  } catch (error) {
    console.log(error.message);
  }
});

router.post("/newUser", cors(), soloAdmin, async function (req, res) {
  showLog(req, res);
  let datos = {
    nombre: req.sanitize(req.body.nombre),
    username: req.sanitize(req.body.username),
    password: req.sanitize(req.body.password),
    email: req.sanitize(req.body.email),
    idbuk: req.sanitize(req.body.idbuk),
  };
  datos.password = bcrypt.hashSync(datos.password, 10);
  try {
    let result = await usuario.create(datos);
    result["error"] = false;
    res.send(result);
  } catch (error) {
    console.log({ username: false, error: error.message });
  }
});

router.post("/updateUser", cors(), soloAdmin, async function (req, res) {
  showLog(req, res);
  let datos = {};
  if (req.body.password?.length > 0) {
    datos = {
      nombre: req.sanitize(req.body.nombre),
      username: req.sanitize(req.body.username),
      password: req.sanitize(req.body.password),
      email: req.sanitize(req.body.email),
      idbuk: req.sanitize(req.body.idbuk),
    };
    datos.password = bcrypt.hashSync(datos.password, 10);
  } else {
    datos = {
      nombre: req.sanitize(req.body.nombre),
      username: req.sanitize(req.body.username),
      email: req.sanitize(req.body.email),
      idbuk: req.sanitize(req.body.idbuk),
    };
  }

  try {
    let result = await usuario.update(datos, {
      where: { idUsuario: req.sanitize(req.body.idUsuario) },
    });
    result["error"] = false;
    res.send(result);
  } catch (error) {
    console.log({ username: false, error: error.message });
  }
});

const existeUsuario = async (email) => {
  let sql = "";
  sql += "select idUsuario from usuarios where email=:email";
  try {
    let data = await sequelize.query(sql, { replacements: { email } });
    data = data[0];
    if (data.length > 0) {
      return true;
    } else {
      return false;
    }
  } catch (error) {
    console.log(error.message);
  }
};

// Pantallas que están en "aplicacions" y que el usuario no tiene en "privilegios".
const getRutasBloqueadas = async (idUsuario) => {
  const sql = `select a.ruta from aplicacions a
               where not exists (select 1 from privilegios p
                                 join aplicacions a2 on a2.idAplicacion = p.idAplicacion
                                 where p.idUsuario = :idUsuario and a2.ruta = a.ruta)`;
  const data = await sequelize.query(sql, { replacements: { idUsuario } });
  return data[0].map((e) => e.ruta);
};

// Contraseñas incorrectas seguidas, por usuario y equipo. Mismo límite que Login.jsx.
// shortcut: en memoria, pasar a una tabla si el back corre en más de un proceso.
const fallosLogin = new Map();
const MAX_FALLOS_LOGIN = 5;
const BLOQUEO_LOGIN = 15 * 60 * 1000;

// remoteAddress y no req.ip: req.ip se puede falsear con X-Forwarded-For.
const claveLogin = (req, email) => `${email.trim().toLowerCase()}|${req.socket.remoteAddress}`;

// Cuenta el intento y devuelve 0, o los minutos que faltan si está bloqueado.
const contarIntentoLogin = (clave) => {
  const ahora = Date.now();
  for (const [k, f] of fallosLogin) if (ahora >= f.vence) fallosLogin.delete(k);
  const cantidad = fallosLogin.get(clave)?.cantidad || 0;
  if (cantidad >= MAX_FALLOS_LOGIN) {
    return Math.ceil((fallosLogin.get(clave).vence - ahora) / 60000);
  }
  fallosLogin.set(clave, { cantidad: cantidad + 1, vence: ahora + BLOQUEO_LOGIN });
  return 0;
};

router.post("/login", cors(), async function (req, res) {
  try {
    const bytes = CryptoJS.AES.decrypt(req.body.data, "ZP7777");
    const decryptedData = JSON.parse(bytes.toString(CryptoJS.enc.Utf8));

    let email = req.sanitize(decryptedData.email);
    let password = req.sanitize(decryptedData.password);
    let sql = "";
    sql += "select u.*, isnull(r.tipousuario,'general') tipousuario from usuarios u " +
      " left join responsables r on r.mail = u.email " +
      "   where u.email=:email";
    let data = await sequelize.query(sql, { replacements: { email } });
    data = data[0][0];

    // El email de la base, para que escribirlo distinto no abra otra cuenta de intentos.
    const clave = claveLogin(req, data?.email ?? email);
    // Se cuenta antes de comparar, para que varios intentos a la vez no pasen el límite.
    const minutos = contarIntentoLogin(clave);
    if (minutos) {
      return res.status(429).send({
        username: false,
        bloqueado: true,
        error: `Demasiados intentos fallidos. Intenta de nuevo en ${minutos} minuto(s).`,
      });
    }

    if (!data || !(await bcrypt.compare(password, data.password))) {
      return res.send({ username: false, error: "Usuario o contraseña incorrectos" });
    }

    fallosLogin.delete(clave);
    delete data.password;
    const rutasBloqueadas = await getRutasBloqueadas(data.idUsuario);
    // Sesión nueva en cada inicio, para no reutilizar una anterior.
    req.session.regenerate(function (err) {
      if (err) {
        console.log(err.message);
        return res.status(500).send({ username: false, error: "No se pudo iniciar sesión" });
      }
      req.session.usuario = {
        idUsuario: data.idUsuario,
        username: data.username,
        email: data.email,
        rutasBloqueadas,
      };
      console.log(
        "Logeado: ",
        email,
        new Date().toLocaleString("es-ES", { timeZone: timezone }),
      );
      data["error"] = false;
      res.send(data);
    });
  } catch (error) {
    console.log(error.message);
    res.status(500).send({ username: false, error: "No se pudo iniciar sesión" });
  }
});

router.post("/logout", cors(), async function (req, res) {
  showLog(req, res);
  req.session.destroy(() => {
    res.send({ username: false, email: false, error: false });
  });
});

router.post("/register", cors(), soloAdmin, async function (req, res) {
  showLog(req, res);
  const saltRounds = 10;
  bcrypt.hash(
    req.sanitize(req.body.password),
    saltRounds,
    async function (err, hash) {
      let datos = {
        nombre: req.sanitize(req.body.nombre),
        username: req.sanitize(req.body.username),
        password: hash,
        email: req.sanitize(req.body.email),
        idbuk: req.sanitize(req.body.idbuk),
      };
      try {
        let result = await usuario.create(datos);
        result["error"] = false;
        res.send(result);
      } catch (error) {
        res.send({
          username: false,
          error: "Usuario ya existe, revise email o username",
        });
      }
    },
  );
});

// Códigos para recuperar la contraseña, por email. Solo existen en el servidor.
// shortcut: en memoria, pasar a una tabla si el back corre en más de un proceso.
const codigos = new Map();
const VIGENCIA_CODIGO = 10 * 60 * 1000;
const MAX_INTENTOS = 5;
const MAX_CODIGOS_POR_HORA = 3;

router.get("/recoverGetCodigo/:email", cors(), async function (req, res) {
  try {
    const email = req.sanitize(req.params.email).trim().toLowerCase();

    if (await existeUsuario(email)) {
      const unaHoraAtras = Date.now() - 60 * 60 * 1000;
      const envios = (codigos.get(email)?.envios || []).filter((e) => e > unaHoraAtras);
      if (envios.length < MAX_CODIGOS_POR_HORA) {
        const codigo = String(crypto.randomInt(100000, 1000000));
        codigos.set(email, {
          codigo,
          vence: Date.now() + VIGENCIA_CODIGO,
          intentos: 0,
          envios: [...envios, Date.now()],
        });
        // Sin await: la demora del correo revelaría si el usuario existe.
        enviaCorreo(
          email,
          "Recuperar contraseña",
          "<h1>Codigo de verificacion</h1><p>Codigo: " +
          codigo +
          "</p><p>Este codigo es valido por 10 minutos</p>",
        ).catch((err) => {
          console.log("No se pudo enviar el código:", err.message);
          // El correo no salió: no cuenta para el límite por hora.
          codigos.set(email, { envios });
        });
      }
    }
    // Misma respuesta exista o no el usuario.
    res.send({ error: false });
  } catch (error) {
    console.log(error.message);
    res.status(500).send({ error: true, mensaje: "No se pudo solicitar el código" });
  }
});

// Valida el código y lo consume: sirve una sola vez.
const usarCodigo = (email, codigo) => {
  const guardado = codigos.get(email);
  if (!guardado?.codigo || Date.now() > guardado.vence) return false;
  guardado.intentos += 1;
  const correcto = guardado.codigo === String(codigo);
  if (correcto || guardado.intentos >= MAX_INTENTOS) guardado.codigo = null;
  return correcto;
};

var mailServer = process.env.MAIL_SERVER;
var mailUsu = process.env.MAIL_USUARIO;
var mailPwd = process.env.MAIL_CONTRASENA;
var mailPort = process.env.MAIL_SMTPPORT;

var enviaCorreo = function (destinatarios, asunto, texto) {
  return new Promise(function (resolve, reject) {
    const transporter = nodemailer.createTransport({
      host: mailServer,
      port: mailPort,
      ignoreTLS: false,
      secure: process.env.MAIL_SMTSECURE,
      auth: {
        user: mailUsu,
        pass: mailPwd,
      },
    });

    var mailOptions = {
      from: mailUsu,
      to: destinatarios,
      subject: asunto,
      html: texto,
      // attachments: [{
      //     filename: 'Afijo.csv',
      //     path: nombreArchivo,
      //     contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      // }]
    };

    transporter.sendMail(mailOptions, function (err, info) {
      if (err) {
        console.log(err);
        reject(err);
      } else {
        console.log("correo enviado");
        resolve("correo enviado");
      }
    });
  });
};

router.post("/recoverUpdatePassword", cors(), async function (req, res) {
  try {
    const email = String(req.sanitize(req.body.email) ?? "").trim().toLowerCase();
    const password = req.sanitize(req.body.password);
    if (typeof password !== "string" || password.trim().length < 6) {
      return res
        .status(400)
        .send({ error: true, mensaje: "La contraseña debe tener al menos 6 caracteres" });
    }
    if (!usarCodigo(email, req.body.codigo)) {
      return res.status(400).send({
        error: true,
        codigoInvalido: true,
        mensaje: "Código incorrecto o vencido. Revíselo o solicite uno nuevo.",
      });
    }
    await sequelize.query("update usuarios set password=:password where email=:email", {
      replacements: { password: await bcrypt.hash(password, 10), email },
    });
    // Puede entrar enseguida con la nueva, desde cualquier equipo.
    for (const k of fallosLogin.keys()) if (k.startsWith(`${email}|`)) fallosLogin.delete(k);
    res.send({ error: false });
  } catch (error) {
    console.log(error.message);
    res.status(500).send({ error: true, mensaje: "No se pudo cambiar la contraseña" });
  }
});

router.get("/getUsuarioFuncion/:idfuncion", cors(), soloAdmin, async function (req, res) {
  let datos = {
    idfuncion: req.sanitize(req.params.idfuncion),
  };

  let sql = "";
  sql += "select u.idUsuario, u.email from usuarios u ";
  sql += "inner join satsdt_usuarioFunciones uf on uf.idUsuario=u.idUsuario ";
  sql += "where uf.idfuncion=:idfuncion";
  try {
    let data = await sequelize.query(sql, { replacements: { idfuncion: datos.idfuncion } });
    data = data[0];
    res.send(data);
  } catch (error) {
    console.log(error.message);
  }
});

router.post("/addUsuarioFuncion", cors(), soloAdmin, async function (req, res) {
  let datos = {
    idUsuario: req.sanitize(req.body.idUsuario),
    idFuncion: req.sanitize(req.body.idFuncion),
  };
  try {
    // Verificar si ya existe la relación
    const existente = await satsdt_usuarioFunciones.findOne({
      where: {
        idUsuario: datos.idUsuario,
        idfuncion: datos.idFuncion,
      },
    });

    if (existente) {
      res.send({ error: true, mensaje: "La relación ya existe" });
      return;
    }

    let result = await satsdt_usuarioFunciones.create({
      idUsuario: datos.idUsuario,
      idfuncion: datos.idFuncion,
    });
    result["error"] = false;
    res.send(result);
  } catch (error) {
    console.log(error.message);
    res.send({ error: true, mensaje: error.message });
  }
});

router.post("/deleteUsuarioFuncion", cors(), soloAdmin, async function (req, res) {
  let datos = {
    idUsuario: req.sanitize(req.body.idUsuario),
    idFuncion: req.sanitize(req.body.idFuncion),
  };
  try {
    let result = await satsdt_usuarioFunciones.destroy({
      where: {
        idUsuario: datos.idUsuario,
        idfuncion: datos.idFuncion,
      },
    });
    result["error"] = false;
    res
      .status(200)
      .send({ error: false, mensaje: "Relación eliminada correctamente" });
  } catch (error) {
    console.log(error.message);
    res.status(500).send({ error: true, mensaje: error.message });
  }
});

router.get("/getUsuarios", cors(), soloAdmin, async function (req, res) {
  let datos = {
    idfuncion: req.sanitize(req.params.idfuncion),
  };

  let sql = "";
  sql += "select u.idUsuario, u.email from usuarios u ";
  // sql +=
  //   "where u.idUsuario not in (select idUsuario from satsdt_usuarioFunciones)";
  sql += " order by u.email";
  try {
    let data = await sequelize.query(sql);
    data = data[0];
    res.send(data);
  } catch (error) {
    console.log(error.message);
  }
});

module.exports = router;
