const mysql = require('mysql2/promise');
const dotenv = require('dotenv');

dotenv.config();

const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT, 10) || 3306,
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'obms',
  waitForConnections: true,
  connectionLimit: parseInt(process.env.DB_CONNECTION_LIMIT, 10) || 10,
  queueLimit: 0,
  timezone: '+00:00',
  dateStrings: true
});

/**
 * Execute a parameterized SQL query
 * @param {string} sql - SQL query string with ? placeholders
 * @param {Array} params - Array of parameters to bind
 * @returns {Promise<Array>} Query results
 */
const query = async (sql, params = []) => {
  const [results] = await pool.execute(sql, params);
  return results;
};

/**
 * Get a connection from pool (useful for transactions)
 * @returns {Promise<mysql.PoolConnection>}
 */
const getConnection = async () => {
  return await pool.getConnection();
};

/**
 * Helper to run operations within a database transaction
 * Automatically commits on success and rolls back on failure
 * @param {Function} callback - Async function that receives the connection
 * @returns {Promise<*>} Result of callback
 */
const withTransaction = async (callback) => {
  const connection = await getConnection();
  try {
    await connection.beginTransaction();
    const result = await callback(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

/**
 * Verify database connectivity
 * @returns {Promise<boolean>}
 */
const testConnection = async () => {
  try {
    const connection = await pool.getConnection();
    connection.release();
    return true;
  } catch (error) {
    console.warn(`[Database Warning] Unable to connect to MySQL (${error.message}). Ensure MySQL is running with DB_NAME="${process.env.DB_NAME || 'obms'}".`);
    return false;
  }
};

module.exports = {
  pool,
  query,
  getConnection,
  withTransaction,
  testConnection
};
