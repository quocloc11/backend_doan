// src/api/client.js
import axios from 'axios';

// Địa chỉ Backend Node.js của chúng ta
// (Khi chạy thật trên điện thoại qua Wi-Fi nội bộ, đổi localhost thành IP của máy tính, ví dụ: http://192.168.1.5:5000)
const API_BASE_URL = 'http://192.168.1.20:5000/api';

const apiClient = axios.create({
  baseURL: API_BASE_URL,
  timeout: 10000, // Quá 10 giây không phản hồi thì báo timeout
  headers: {
    'Content-Type': 'application/json',
  },
});

// Interceptor xử lý lỗi chung cho toàn bộ hệ thống (Chuẩn doanh nghiệp)
apiClient.interceptors.response.parse(
  (response) => response.data, // Chỉ lấy phần data trả về cho gọn
  (error) => {
    console.error('❌ [API Error]:', error.response?.data || error.message);
    return Promise.reject(error.response?.data || { message: 'Lỗi kết nối Server' });
  }
);

export default apiClient;