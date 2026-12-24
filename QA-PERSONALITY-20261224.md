# Kiểm thử phong cách hội thoại ngày 24/12/2026
- Phong cách: lời nói thân thiện, ngắn, tự nhiên; tự xưng em, gọi quý khách; giữ nguyên cấu hình nhận diện, TTS, model, cơ chế ngắt lời và hạn chế độ trễ của bản đã triển khai.
- Test toàn bộ qua entry point mô phỏng webhook/Twilio WebSocket và luồng ứng dụng: 49/49 đạt, 0 lỗi. Không gọi API có phí trong kiểm thử.
- Không thay đổi dữ liệu đặt bàn, quy tắc xác nhận, hoặc cơ chế trạng thái truyện. Không thêm lời giải/đoạn truyện cố định.
- Chưa đo cảm nhận giọng, độ trễ, hay độ chính xác nhận diện qua cuộc gọi thật trên bản này. Giọng đọc không đổi; tính cách được thể hiện bằng cách chọn lời và nhịp câu, không phải đổi trình tổng hợp âm.
