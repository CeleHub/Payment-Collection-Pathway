const { pool, db, isPostgres } = require('../db');

/**
 * Script to clean all donation records and processed email history
 * while PRESERVING the WhatsApp login session in baileys_auth.
 * 
 * Run with: npm run db:reset
 */
async function resetDatabase() {
  const clearEmails = process.argv.includes('--all') || process.argv.includes('--emails');
  console.log(`🧹 Clearing test donation records${clearEmails ? ' and email tracking history' : ''}...`);

  try {
    if (isPostgres && pool) {
      await pool.query('TRUNCATE TABLE donations RESTART IDENTITY');
      if (clearEmails) {
        await pool.query('TRUNCATE TABLE processed_emails');
        console.log('🧹 Processed email tracking was also cleared (--all).');
      } else {
        console.log('🔒 Processed email tracking preserved: Old test emails in your inbox will NOT be re-imported.');
      }
      console.log('✅ [Neon PostgreSQL] Donations cleared successfully!');
      console.log('🔒 WhatsApp login session preserved (no need to rescan QR code).');
      process.exit(0);
    } else if (db) {
      await new Promise((resolve, reject) => {
        db.serialize(() => {
          db.run('DELETE FROM donations');
          if (clearEmails) {
            db.run('DELETE FROM processed_emails', (err) => {
              if (err) return reject(err);
              resolve();
            });
          } else {
            resolve();
          }
        });
      });
      if (clearEmails) {
        console.log('🧹 Processed email tracking was also cleared (--all).');
      } else {
        console.log('🔒 Processed email tracking preserved: Old test emails in your inbox will NOT be re-imported.');
      }
      console.log('✅ [SQLite] Local donations cleared successfully!');
      console.log('🔒 WhatsApp login session preserved.');
      process.exit(0);
    } else {
      console.log('⚠️ No active database connection found.');
      process.exit(1);
    }
  } catch (err) {
    console.error('❌ Failed to clear database:', err.message);
    process.exit(1);
  }
}

resetDatabase();

