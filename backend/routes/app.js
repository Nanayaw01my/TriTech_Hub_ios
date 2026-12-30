const express = require('express');
const router = express.Router();
const { checkUpdate, latestApk } = require('../controllers/appController');

// OTA update check — public (the app calls this before the user logs in).
router.post('/updates', checkUpdate);
router.get('/updates', checkUpdate);
// Version and size of the Android app file, for the public /app download page.
router.get('/latest', latestApk);

module.exports = router;
