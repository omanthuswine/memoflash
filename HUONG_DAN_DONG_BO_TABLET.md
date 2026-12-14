# Hướng dẫn dùng MemoFlash trên Máy tính bảng Android & Đồng bộ Google Drive

Bạn chỉ cần thiết lập **1 lần duy nhất** (~5 phút), hoàn toàn **miễn phí**, dữ liệu nằm trong vùng lưu trữ riêng (`appDataFolder`) trên chính tài khoản Google Drive của bạn (người khác không xem được).

---

## Bước 1: Đưa MemoFlash lên GitHub Pages (miễn phí)
1. Tạo tài khoản hoặc đăng nhập [GitHub](https://github.com), tạo một repository mới (đặt tên ví dụ `memoflash`).
   - *Lưu ý*: để dùng GitHub Pages miễn phí, repository cần ở chế độ **Public** (nhưng đừng lo — **dữ liệu học tập và ghi chú của bạn KHÔNG đẩy lên GitHub**, vì `.gitignore` đã loại trừ sẵn mọi file dữ liệu cá nhân).
2. Tải toàn bộ thư mục `MemoFlash` lên repository đó (`git push` hoặc upload trên web GitHub).
3. Vào **Settings → Pages** trong repository:
   - **Source**: `Deploy from a branch`
   - **Branch**: chọn `main` (hoặc `master`), thư mục `/ (root)` → bấm **Save**.
4. Chờ ~1 phút để GitHub cấp địa chỉ web:
   `https://omanthuswine.github.io/memoflash/`

---

## Bước 2: Tạo Google OAuth Client ID (miễn phí)
1. Mở [Google Cloud Console](https://console.cloud.google.com/) bằng tài khoản Google của bạn.
2. Tạo một Project mới (tên tùy ý, ví dụ `MemoFlash Sync`).
3. Vào **APIs & Services → Library**, tìm **Google Drive API** và bấm **Enable**.
4. Vào **Google Auth platform** (hoặc **APIs & Services → OAuth consent screen**):
   - Chọn **External**, điền tên ứng dụng `MemoFlash` và email của bạn.
   - Ở mục **Audience / Test users**: bấm **Add users** và thêm **địa chỉ Gmail của bạn** (quan trọng, nếu thiếu sẽ bị chặn khi đăng nhập).
5. Vào **Clients** (hoặc **Credentials → Create Credentials → OAuth client ID**):
   - **Application type**: chọn **Web application**.
   - Ở **Authorized JavaScript origins**, bấm **Add URI** để thêm đủ 2 dòng sau:
     - `http://localhost:7823` *(cho PC)*
     - `https://omanthuswine.github.io` *(cho Tablet Android — không có dấu `/` hay `/memoflash` ở cuối)*
   - Bấm **Create** và copy **Client ID** (dạng `123456...-xxxx.apps.googleusercontent.com`).

---

## Bước 3: Kết nối trên PC trước
1. Mở MemoFlash trên PC (`http://localhost:7823`) → nhấn **`Ctrl + F5`**.
2. Vào **Cài đặt → ☁️ Đồng bộ Google Drive**:
   - Dán **Google OAuth Client ID** vừa tạo → bấm **💾 Lưu ID**.
   - Ô link web đã điền sẵn `https://omanthuswine.github.io/memoflash/`.
   - Bấm **🔑 Đăng nhập Google** → chọn tài khoản Google → cấp quyền cho ứng dụng.
   - Đợi thấy trạng thái **🟢 Đã kết nối Google Drive** (toàn bộ thẻ, ghi chú, ảnh, Pomodoro, chi tiêu đã được đẩy lên Drive).
3. Bấm **📱 Copy link mở trên Tablet** và gửi link đó sang máy tính bảng Android (qua Zalo/Messenger/email cho chính mình).

---

## Bước 4: Mở và cài thành App trên Máy tính bảng Android
1. Trên máy tính bảng Android, mở **link vừa gửi** bằng trình duyệt **Chrome** (hoặc Brave/Edge).
   - Link đã tự gắn sẵn Client ID nên bạn không cần nhập lại.
2. Vào **Cài đặt → ☁️ Đồng bộ Google Drive → 🔑 Đăng nhập Google** bằng cùng tài khoản Gmail ở Bước 2.
   - Toàn bộ dữ liệu & ảnh ghi chú từ PC sẽ tự tải về máy tính bảng!
3. Bấm **📲 Cài thành App** (hoặc menu **⋮ → Thêm vào màn hình chính / Cài đặt ứng dụng**) để tạo biểu tượng MemoFlash như một app Android thực thụ — chạy toàn màn hình và học được **cả khi tắt PC hoặc mất Wi-Fi** (khi có mạng lại sẽ tự đồng bộ).

---

## Mẹo tránh xung đột dữ liệu
- Khi học xong trên máy nào, hãy đợi ~4 giây (hoặc bấm **🔄 Đồng bộ ngay** / chấm trạng thái Drive ở góc dưới thanh bên) trước khi chuyển sang máy kia.
- Nếu lỡ sửa trên cả 2 máy khi mất mạng, lần đồng bộ tiếp theo MemoFlash sẽ **tự gộp từng ghi chú, từng thẻ**. Riêng khi cùng một ghi chú bị sửa chữ ở cả 2 máy thì giữ bản mới hơn, bản kia lưu thành ghi chú riêng có chữ **"(bản trùng …)"** để bạn xem lại.
- Trước mỗi lần nhận dữ liệu từ Drive, app tự sao lưu bản trên máy. Cần quay lại thì vào **Cài đặt → ☁️ Đồng bộ Google Drive → 🛟 Sao lưu tự động → Khôi phục**.
