# QA hội thoại và giữ ngôn ngữ – 24/12/2026
- Lỗi tái hiện: kiểm thử hồi quy câu hỏi xen ngang lúc hỏi tên thất bại khi dùng session.js phiên bản trước, với nhãn STT và mô hình tiếng Anh sai.
- Sửa tầng ngôn ngữ chung: ưu tiên lời nói có dấu/đủ tín hiệu ngôn ngữ; tên, số, mã, từ mượn và tiếng đệm mơ hồ giữ ngôn ngữ phiên gọi. Nhãn mô hình/STT chỉ bổ trợ, không ghi đè tín hiệu rõ. Lời nói tiếng Anh rõ ràng vẫn chuyển được; nói lại tiếng Việt thì quay về. Không nhận diện giới tính.
- Kiểm thử xen ngang trên nhiều giai đoạn: giờ mở cửa, thực đơn, món chay, dị ứng, địa điểm, kiểm tra chỗ, đổi giờ, nói ngoài lề, tên và số. Giữ draft; chỉ xác nhận chính thức mới ghi dữ liệu. Không thêm quy tắc đặt bàn riêng cho một câu.
- 51/51 test, 0 lỗi trên bản mới; dùng dữ liệu và API giả lập kiểm thử, không phát sinh cuộc gọi. Giọng, STT, thời điểm chốt câu 850 ms và cơ chế ngắt lời giữ nguyên.
- Cần kiểm chứng cuộc gọi thật: loa trong/ngoài, không ngắt lời rồi mới kiểm tra ngắt lời. Phân biệt không có/thiếu/sai transcript với đúng transcript nhưng sai ngôn ngữ. First playback có thể là lời chờ, không phải câu trả lời thực; 850 ms không phải độ trễ tổng.
