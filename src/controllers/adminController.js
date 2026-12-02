// src/controllers/adminController.js
const { db } = require('../config/firebase'); // Hoặc kết nối DB của anh

// 1. Lấy toàn bộ danh sách trạm sạc cho Admin quản lý
const getAllStationsAdmin = async (req, res) => {
  try {
    const snapshot = await db.collection('Stations').get();
    const stations = snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }));
    return res.status(200).json({ success: true, data: stations });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// 2. Thêm mới một trạm sạc
const createStation = async (req, res) => {
  try {
    const { name, location, latitude, longitude, total_slots, price_per_kwh } = req.body;

    const newStationRef = db.collection('Stations').doc();
    await newStationRef.set({
      name,
      location,
      latitude: Number(latitude),
      longitude: Number(longitude),
      total_slots: Number(total_slots || 6),
      available_slots: Number(total_slots || 6),
      price_per_kwh: Number(price_per_kwh || 3500),
      status: 'Active',
      created_at: new Date().toISOString()
    });

    return res.status(201).json({ success: true, message: 'Thêm trạm sạc thành công!', id: newStationRef.id });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// 3. Cập nhật thông tin / Trạng thái trạm sạc (Bảo trì / Hoạt động)
const updateStation = async (req, res) => {
  try {
    const { id } = req.params;
    const updateData = req.body;

    await db.collection('Stations').doc(id).update(updateData);
    return res.status(200).json({ success: true, message: 'Cập nhật trạm sạc thành công!' });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// 4. Xóa trạm sạc
const deleteStation = async (req, res) => {
  try {
    const { id } = req.params;
    await db.collection('Stations').doc(id).delete();
    return res.status(200).json({ success: true, message: 'Xóa trạm sạc thành công!' });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = {
  getAllStationsAdmin,
  createStation,
  updateStation,
  deleteStation,
};