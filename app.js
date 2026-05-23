import express from 'express';
import Database from 'better-sqlite3';

const app = express();
const PORT = 3000;
const ALLOWED_ORIGINS = ['http://localhost:8080'];

// Permitir llamadas desde el frontend local.
app.use((req, res, next) => {
  const origin = req.headers.origin;

  if (ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }

  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }

  next();
});

// Middleware para parsear payloads JSON
app.use(express.json());


const db = new Database('database_sidpol.db');

// Habilitar llaves foráneas en SQLite
db.pragma('foreign_keys = ON');

// Crear tablas e inicializar tipos emulados si no existen
db.exec(`
  CREATE TABLE IF NOT EXISTS denuncia_robo (
    id_denuncia INTEGER PRIMARY KEY AUTOINCREMENT,
    numero_denuncia TEXT UNIQUE NOT NULL,
    fecha_hora_denuncia TEXT DEFAULT CURRENT_TIMESTAMP,
    comisaria_registro TEXT NOT NULL,
    propietario_dni TEXT NOT NULL,
    propietario_nombres TEXT NOT NULL,
    propietario_apellidos TEXT NOT NULL,
    vehiculo_placa TEXT NOT NULL,
    vehiculo_marca TEXT NOT NULL,
    vehiculo_modelo TEXT NOT NULL,
    vehiculo_color TEXT NOT NULL,
    vehiculo_nro_motor TEXT NOT NULL,
    vehiculo_nro_chasis TEXT NOT NULL,
    hecho_fecha_hora TEXT NOT NULL,
    hecho_distrito TEXT NOT NULL,
    hecho_direccion TEXT NOT NULL,
    hecho_relato TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS historial_estado_vehiculo (
    id_historial INTEGER PRIMARY KEY AUTOINCREMENT,
    id_denuncia INTEGER NOT NULL,
    estado_actual TEXT NOT NULL CHECK(estado_actual IN ('CON_ORDEN_CAPTURA', 'SIN_ORDEN', 'ENCONTRADO', 'SINIESTRADO', 'DEPOSITO', 'DEVUELTO')),
    fecha_cambio TEXT DEFAULT CURRENT_TIMESTAMP,
    efectivo_responsable TEXT,
    nro_documento_sustento TEXT,
    observaciones TEXT,
    FOREIGN KEY (id_denuncia) REFERENCES denuncia_robo(id_denuncia) ON DELETE RESTRICT
  );
`);

console.log('⚡ Base de datos SQLite inicializada correctamente.');


/**
 * 1. POST /api/sidpol/denuncias
 * PROPÓSITO: Registrar una denuncia de robo e iniciar automáticamente su ORDEN DE CAPTURA.
 */
app.post('/api/sidpol/denuncias', (req, res) => {
  const {
    numero_denuncia, comisaria_registro, propietario_dni, propietario_nombres,
    propietario_apellidos, vehiculo_placa, vehiculo_marca, vehiculo_modelo,
    vehiculo_color, vehiculo_nro_motor, vehiculo_nro_chasis, hecho_fecha_hora,
    hecho_distrito, hecho_direccion, hecho_relato, efectivo_responsable
  } = req.body;

  // Validación básica
  if (!numero_denuncia || !vehiculo_placa || !propietario_dni) {
    return res.status(400).json({ error: 'Faltan campos mandatorios (numero_denuncia, vehiculo_placa, propietario_dni)' });
  }

  // Ejecutamos ambas inserciones en una transacción atómica
  const registrarDenunciaTransaccion = db.transaction(() => {
    // Inserción en tabla maestra
    const stmtMaster = db.prepare(`
      INSERT INTO denuncia_robo (
        numero_denuncia, comisaria_registro, propietario_dni, propietario_nombres,
        propietario_apellidos, vehiculo_placa, vehiculo_marca, vehiculo_modelo,
        vehiculo_color, vehiculo_nro_motor, vehiculo_nro_chasis, hecho_fecha_hora,
        hecho_distrito, hecho_direccion, hecho_relato
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const infoMaster = stmtMaster.run(
      numero_denuncia, comisaria_registro, propietario_dni, propietario_nombres,
      propietario_apellidos, vehiculo_placa.toUpperCase(), vehiculo_marca, vehiculo_modelo,
      vehiculo_color, vehiculo_nro_motor, vehiculo_nro_chasis, hecho_fecha_hora,
      hecho_distrito.toUpperCase(), hecho_direccion, hecho_relato
    );

    const idDenunciaGenerado = infoMaster.lastInsertRowid;

    // Inserción automática del estado inicial en la tabla detalle
    const stmtDetail = db.prepare(`
      INSERT INTO historial_estado_vehiculo (
        id_denuncia, estado_actual, efectivo_responsable, nro_documento_sustento, observaciones
      ) VALUES (?, 'CON_ORDEN_CAPTURA', ?, ?, 'Orden de captura emitida automáticamente por registro de denuncia.')
    `);

    stmtDetail.run(idDenunciaGenerado, efectivo_responsable || 'SISTEMA_AUTOMATICO', numero_denuncia);

    return idDenunciaGenerado;
  });

  try {
    const idNuevaDenuncia = registrarDenunciaTransaccion();
    res.status(201).json({
      mensaje: 'Denuncia registrada con éxito y vehículo puesto bajo orden de captura.',
      id_denuncia: idNuevaDenuncia,
      numero_denuncia,
      estado_inicial: 'CON_ORDEN_CAPTURA'
    });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return res.status(409).json({ error: `El número de denuncia '${numero_denuncia}' ya existe en el SIDPOL.` });
    }
    res.status(500).json({ error: 'Fallo interno al procesar el registro policial.', detalle: error.message });
  }
});

/**
 * 2. PATCH /api/sidpol/vehiculos/baja
 * PROPÓSITO: Solicitar la baja de requisitoria (Cambiar estado a 'SIN_ORDEN' o 'DEVUELTO').
 */
app.patch('/api/sidpol/vehiculos/baja', (req, res) => {
  const { vehiculo_placa, nro_documento_sustento, efectivo_responsable, observaciones, motivo_baja } = req.body;

  if (!vehiculo_placa || !nro_documento_sustento) {
    return res.status(400).json({ error: 'Se requiere la placa del vehículo y el número de documento de sustento legal.' });
  }

  // 1. Buscar la última denuncia activa de esa placa
  const denuncia = db.prepare(`
    SELECT id_denuncia, numero_denuncia FROM denuncia_robo 
    WHERE vehiculo_placa = ? 
    ORDER BY id_denuncia DESC LIMIT 1
  `).get(vehiculo_placa.toUpperCase());

  if (!denuncia) {
    return res.status(404).json({ error: `No se registran denuncias previas para la placa vehicular ${vehiculo_placa}.` });
  }

  // Determinar el nuevo estado (Por defecto SIN_ORDEN si no envían DEVUELTO)
  const nuevoEstado = motivo_baja === 'DEVUELTO' ? 'DEVUELTO' : 'SIN_ORDEN';

  try {
    // 2. Insertar el nuevo estado en el historial sin borrar los anteriores (Mantiene auditoría)
    const stmtBaja = db.prepare(`
      INSERT INTO historial_estado_vehiculo (
        id_denuncia, estado_actual, efectivo_responsable, nro_documento_sustento, observaciones
      ) VALUES (?, ?, ?, ?, ?)
    `);

    stmtBaja.run(
      denuncia.id_denuncia,
      nuevoEstado,
      efectivo_responsable || 'AUTORIDAD_JUDICIAL',
      nro_documento_sustento,
      observaciones || 'Baja de captura tramitada de forma regular.'
    );

    res.status(200).json({
      mensaje: `Baja de requisitoria procesada con éxito. Vehículo pasa al estado legal: ${nuevoEstado}.`,
      vehiculo_placa: vehiculo_placa.toUpperCase(),
      referencia_denuncia: denuncia.numero_denuncia,
      nuevo_estado: nuevoEstado
    });
  } catch (error) {
    res.status(500).json({ error: 'Error al insertar la actualización de baja en el SIDPOL.', detalle: error.message });
  }
});

/**
 * 3. GET /api/sidpol/vehiculos/requisitoria/:placa
 * PROPÓSITO: Endpoint auxiliar útil para que tu sistema de cámaras verifique el estado actual rápidamente.
 */
app.get('/api/sidpol/vehiculos/requisitoria/:placa', (req, res) => {
  const { placa } = req.params;

  const query = `
    SELECT d.vehiculo_placa, d.numero_denuncia, h.estado_actual, h.fecha_change AS ultima_actualizacion
    FROM denuncia_robo d
    JOIN historial_estado_vehiculo h ON d.id_denuncia = h.id_denuncia
    WHERE d.vehiculo_placa = ?
    ORDER BY h.id_historial DESC LIMIT 1
  `;

  // En SQLite realizamos una pequeña adaptación de nombres de campos si fuese necesario
  const tracking = db.prepare(`
    SELECT d.vehiculo_placa, d.numero_denuncia, h.estado_actual, h.fecha_cambio
    FROM denuncia_robo d
    JOIN historial_estado_vehiculo h ON d.id_denuncia = h.id_denuncia
    WHERE d.vehiculo_placa = ?
    ORDER BY h.id_historial DESC LIMIT 1
  `).get(placa.toUpperCase());

  if (!tracking) {
    return res.status(200).json({ placa: placa.toUpperCase(), tieneOrdenCaptura: false, estado_actual: 'SIN_NOVEDAD' });
  }

  res.status(200).json({
    placa: tracking.vehiculo_placa,
    numero_denuncia: tracking.numero_denuncia,
    estado_actual: tracking.estado_actual,
    tieneOrdenCaptura: tracking.estado_actual === 'CON_ORDEN_CAPTURA'
  });
});

// Levantar el servidor de simulación
app.listen(PORT, () => {
  console.log(`🚀 Simulador SIDPOL escuchando en http://localhost:${PORT}`);
});

/**
 * 4. GET /api/sidpol/vehiculos/capturas-activas
 * PROPÓSITO: Listar todos los vehículos que tienen orden de captura VIGENTE en el sistema.
 * NOTA: Resuelve la subconsulta para obtener solo el último estado de cada denuncia.
 */
app.get('/api/sidpol/vehiculos/capturas-activas', (req, res) => {
  try {
    // Consulta SQL que obtiene la denuncia y los datos del vehículo,
    // asegurándose de que su último estado en el historial sea 'CON_ORDEN_CAPTURA'
    const query = `
      SELECT 
        d.id_denuncia,
        d.numero_denuncia,
        d.fecha_hora_denuncia,
        d.comisaria_registro,
        d.vehiculo_placa,
        d.vehiculo_marca,
        d.vehiculo_modelo,
        d.vehiculo_color,
        h.estado_actual,
        h.fecha_cambio AS fecha_orden_captura,
        h.efectivo_responsable,
        h.observaciones,
        h.fecha_cambio as fecha_captura
      FROM denuncia_robo d
      JOIN historial_estado_vehiculo h ON d.id_denuncia = h.id_denuncia
      WHERE h.id_historial = (
        SELECT sub.id_historial 
        FROM historial_estado_vehiculo sub 
        WHERE sub.id_denuncia = d.id_denuncia 
        ORDER BY sub.fecha_cambio DESC, sub.id_historial DESC 
        LIMIT 1
      )
      AND h.estado_actual = 'SIN_ORDEN'
      ORDER BY h.fecha_cambio DESC;
    `;

    const listaCapturas = db.prepare(query).all();

    res.status(200).json({
      total_requisitorias_vigentes: listaCapturas.length,
      timestamp_consulta: new Date().toISOString(),
      vehiculos: listaCapturas
    });

  } catch (error) {
    res.status(500).json({ 
      error: 'Error al listar los vehículos con orden de captura activa.', 
      detalle: error.message 
    });
  }
});
