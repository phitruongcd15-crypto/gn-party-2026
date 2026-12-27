// Dan URL Web app Apps Script sau khi deploy (khong phai bi mat). Khong ghi mat khau host o day.
window.GAME_API = "https://script.google.com/macros/s/AKfycbzgO_0DRw1opKUyJy5Mkr5N3Ew5YQ74AWAOhdeHGvfjg0m2OkV2Xq9tM3snE5pCwFU3/exec";
window.STORES = ["Việt Trì","Tuyên Quang","Phú Thọ","Yên Bái","Văn Quán","Quang Trung Hà Đông","Hà Đông","Royal City","Nguyễn Chí Thanh","Hoài Đức","Đan Phượng","Hòa Bình","Khách mời / BTC"];
window.GOAL = 100;      // diem ve dich
window.LIMIT = 20;      // giay moi cau
window.CLOUD_Q = "Điều ước của bạn trong năm 2027 là gì?";
// Cau hoi mau, a = chi so dap an dung (0-3). Sua theo y BTC.
window.QUESTIONS = [
 {t:"YEP 2026 tổ chức tại địa điểm nào?",o:["Lưng Đồi Camping","Hồ Tây","Sapa","Ba Vì"],a:0},
 {t:"YEP 2026 diễn ra vào những ngày nào?",o:["27 và 28/12","29 và 30/12","30 và 31/12","28 và 29/12"],a:1},
 {t:"YEP lần này thuộc khu vực nào?",o:["Tây Bắc Bộ","Đông Nam Bộ","Tây Nguyên","Đồng bằng sông Cửu Long"],a:0},
 {t:"Địa điểm YEP thuộc tỉnh nào?",o:["Hòa Bình","Phú Thọ","Yên Bái","Sơn La"],a:1},
 {t:"Một năm có bao nhiêu tháng?",o:["10","11","12","13"],a:2},
 {t:"Trò chơi dân gian nào cần hai đội cùng kéo một sợi dây?",o:["Nhảy sạp","Kéo co","Ném còn","Bịt mắt bắt dê"],a:1},
 {t:"Món nào có trong thực đơn tiệc YEP?",o:["Dê tái chanh","Sushi","Pizza","Phở bò"],a:0},
 {t:"Tráng miệng trong thực đơn YEP là gì?",o:["Bưởi đỏ","Chè khúc bạch","Kem","Bánh flan"],a:0}
];
