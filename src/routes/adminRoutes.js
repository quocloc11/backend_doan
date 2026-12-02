// src/routes/adminRoutes.js
const express = require('express');
const router = express.Router();
const { verifyAdmin } = require('../middlewares/authMiddleware');
const { getAllStationsAdmin, createStation, updateStation, deleteStation } = require('../controllers/adminController');

router.use(verifyAdmin); // Chặn toàn bộ nếu không phải admin

router.get('/stations', getAllStationsAdmin);
router.post('/stations', createStation);
router.put('/stations/:id', updateStation);
router.delete('/stations/:id', deleteStation);

module.exports = router;