# 🌟 HƯỚNG DẪN SỬ DỤNG MEMOFLASH
> **Ứng dụng học Flashcard thông minh theo phương pháp lặp lại ngắt quãng (Spaced Repetition)**

---

## 🚀 PHẦN 1: CÁCH MỞ VÀ SỬ DỤNG APP (CHO NGƯỜI NON-TECH)

Bạn có thể mở và dùng MemoFlash theo 2 cách cực kỳ đơn giản dưới đây:

### 🟢 Cách 1: Mở trực tiếp (Không cần cài đặt gì, 1 click dùng ngay)
1. Giải nén thư mục `MemoFlash-App-Backup.zip` ra máy tính.
2. Tìm file **`index.html`** và nhấp đúp vào nó.
3. Ứng dụng sẽ tự động mở trên trình duyệt (Chrome, Cốc Cốc, Edge, Brave...) và bạn có thể học ngay lập tức!
   * *Mọi dữ liệu học tập sẽ được lưu tự động trong trình duyệt của bạn.*

---

### ⚡ Cách 2: Chạy đồng bộ file tự động (Khuyên dùng trên Windows)
1. Máy tính của bạn cần có **Node.js** (Nếu chưa có, chỉ cần vào [nodejs.org](https://nodejs.org) tải bản LTS về, bấm *Next -> Next -> Finish* mất 1 phút).
2. Nhấp đúp vào biểu tượng **`MemoFlash.vbs`** (hoặc icon **`MemoFlash`** trên màn hình Desktop).
3. **Ưu điểm vượt trội:**
   * Không hiện bất kỳ cửa sổ dòng lệnh (terminal) đen nào.
   * Tự động mở trình duyệt lên trang học.
   * Tự động lưu dữ liệu an toàn vào thư mục `Documents\MemoFlash\memoflash_data.json`.
   * **Khi bạn đóng tab web, ứng dụng sẽ tự động tắt hoàn toàn**, không ngốn pin hay RAM chạy ngầm.

---

## 📖 PHẦN 2: HƯỚNG DẪN CÁC TÍNH NĂNG CHÍNH

### 1. 📁 Tạo bộ thẻ (Deck) mới
1. Ở thanh menu bên trái, chọn **Thư viện**.
2. Bấm nút **+ Tạo Deck**.
3. Đặt tên bộ từ vựng (VD: `3000 Từ vựng Oxford`, `Tiếng Anh Giao Tiếp`, `Ngữ pháp TOEIC`...) và chọn biểu tượng emoji tùy thích.
4. Bấm **Tạo Deck**.

---

### 2. ➕ Thêm từ vựng vào bộ thẻ
1. Bấm vào bộ thẻ bạn vừa tạo ➔ Bấm **+ Thêm thẻ**.
2. **Mặt trước:** Nhập từ tiếng Anh (VD: `avenue`). Gõ xong bấm <kbd>Tab</kbd> sang ô khác ➔ app **tự điền loại từ, phiên âm và câu ví dụ** (Wiktionary), VD `presume (v.)` + `(UK) /prɪˈzjuːm/  (US) /prɪˈzuːm/`. Nút **🔎 Tra từ** để tra lại.
   * **Lấy từ Cambridge (CEFR, ví dụ, cụm từ, collocations):** bấm **📖 Cambridge** ➔ trên trang Cambridge bấm <kbd>Ctrl</kbd>+<kbd>A</kbd> rồi <kbd>Ctrl</kbd>+<kbd>C</kbd> ➔ quay lại khung soạn thẻ bấm <kbd>Ctrl</kbd>+<kbd>V</kbd>. Mặt trước thành `presume (v. · C1)`, ô ví dụ có câu ví dụ + "Cụm từ: …" / "Collocations: …" của Cambridge.
3. **Lấy phát âm & IPA tự động:** Bấm nút **🌐 Lấy phát âm & IPA online** ➔ App sẽ tự động tra từ điển để điền phiên âm chuẩn `/ˈævənjuː/` và tích hợp giọng đọc bản xứ.
4. **Mặt sau:** Nhập nghĩa tiếng Việt (VD: `Đại lộ, đường lớn`).
5. **Câu ví dụ (nếu có):** Nhập câu ví dụ để nhớ ngữ cảnh sâu hơn.
6. **Bật/Tắt âm thanh:**
   * Thẻ từ vựng: Giữ nguyên tích chọn `🔊 Bật âm thanh`.
   * Thẻ cấu trúc ngữ pháp (VD: `S + used to + V`): Bỏ tích chọn để giao diện tinh gọn và không đọc công thức.
7. Bấm **Lưu & thêm tiếp** (hoặc <kbd>Ctrl</kbd>+<kbd>Enter</kbd>) để nhập liên tục các từ khác.
8. **Thêm nhiều thẻ một lúc:** Bấm **📋 Thêm nhiều thẻ** ➔ dán cả danh sách, mỗi dòng một thẻ dạng `từ | nghĩa | câu ví dụ` (câu ví dụ không bắt buộc). Có thể dán thẳng từ **Excel / Google Sheets**, hoặc viết `từ - nghĩa`, `từ: nghĩa`. Từ đã có trong deck sẽ được bỏ qua.

---

### 3. 🎯 Cách vào học & Các chế độ học
Vào mục **Học ngay** trên menu bên trái ➔ Chọn bộ thẻ cần học ➔ Chọn chế độ học:

#### A. Chế độ Lật thẻ (Flip Mode - Truyền thống & Hiệu quả nhất)
* Nhấn vào thẻ hoặc phím **<kbd>Space</kbd>** để lật xem nghĩa mặt sau.
* Nhấn phím **<kbd>P</kbd>** (hoặc nút **🔊**) để nghe phát âm chuẩn bản xứ (0ms độ trễ).
* **Đánh giá mức độ nhớ (phím 1 – 4):**
  * <kbd>1</kbd> **Quên:** Nếu bạn chưa nhớ từ này ➔ App sẽ xếp lịch học lại ngay ngày mai.
  * <kbd>2</kbd> **Khó:** Nhớ nhưng mất nhiều thời gian nghĩ.
  * <kbd>3</kbd> **Tốt:** Nhớ chính xác sau vài giây.
  * <kbd>4</kbd> **Dễ:** Nhớ ngay tức khắc không cần suy nghĩ.
* **Chuyển thẻ nhanh:** Dùng phím mũi tên **<kbd>←</kbd>** và **<kbd>→</kbd>** trên bàn phím để lướt tới/lùi giữa các thẻ mà không bị tính điểm. Quay lại thẻ đã chấm và chấm lại thì **kết quả mới thay cho kết quả cũ** (lỡ bấm nhầm "Quên" vẫn sửa được).
* **Sửa thẻ ngay khi đang học:** Thấy gõ sai chính tả / nghĩa? Bấm **✏️ Sửa** (phím <kbd>E</kbd>) để sửa luôn, không cần thoát ra.

#### B. Chế độ Gõ đáp án (Type Mode - Luyện viết từ)
* Bạn có thể chọn hướng học:
  * 🇬🇧 *Nhìn tiếng Anh ➔ Gõ nghĩa tiếng Việt*.
  * 🇻🇳 *Nhìn nghĩa tiếng Việt ➔ Gõ từ tiếng Anh* (bấm nút **⇄ Đổi chiều**).
* **Thuật toán thông minh:** App có khả năng nhận diện dung sai (gõ gần đúng, thiếu dấu phẩy/chấm, hoặc gõ một trong các nghĩa tương đương đều được chấp nhận).
* Gõ xong nhấn <kbd>Enter</kbd> để kiểm tra, nhấn <kbd>Enter</kbd> lần nữa để sang thẻ sau theo gợi ý của app (hoặc <kbd>1</kbd> = Sai, <kbd>3</kbd> = Đúng).

#### C. Chế độ Trắc nghiệm (Quiz Mode - Khởi động nhanh)
* Chọn 1 trong 4 đáp án đúng (phím <kbd>1</kbd>–<kbd>4</kbd>), <kbd>Enter</kbd> để sang câu tiếp theo. Phù hợp khi muốn ôn nhanh từ vựng trước khi kiểm tra.

---

### 4. 🧠 Phương pháp Spaced Repetition (Lặp lại ngắt quãng) hoạt động ra sao?
* Bạn không cần tự nhớ xem ngày nào phải ôn từ nào!
* Thuật toán SM-2 của app tự động tính toán:
  * Từ mới hoặc từ quên ➔ Ôn lại sau **1 ngày**.
  * Khi bạn bắt đầu nhớ ➔ Giãn khoảng cách ra **3 ngày**, rồi **7 ngày**, **21 ngày**, **vài tháng**...
  * Nhờ đó, từ vựng được lặp lại đúng vào "thời điểm bạn chuẩn bị quên", giúp kiến thức in sâu vào trí nhớ dài hạn mà không tốn công học vẹt mỗi ngày.

---

### 5. ↺ Đặt lại bộ đếm ngày học (Reset tiến độ ôn tập)
Nếu bạn muốn học lại từ đầu một thẻ hoặc bài ghi chú như ngày đầu tiên (trạng thái Thẻ mới):
* **Với bài ghi chú**: Trong trang soạn thảo ghi chú, bấm nút **↺ Đặt lại ôn** ở góc trên hoặc nút **↺** ngay cạnh thẻ trạng thái ôn tập.
* **Ôn ghi chú**: bấm **📖 Ôn** (ở Học ngay / Trang chủ) hoặc nút **📖 Ôn tập** trên ghi chú → ghi chú mở trên trang Ghi chú khổ lớn, đọc xong chấm **Quên / Mờ mờ / Nhớ / Thuộc** ở thanh dưới đáy trang (sửa thêm trong lúc ôn vẫn được lưu). Chấm xong app quay về chỗ bạn vừa bấm; **✕** để thoát mà không chấm.
* **Với từng thẻ lẻ**: Trong bảng chi tiết Bộ thẻ (Deck Detail), bấm biểu tượng **↺** ở cuối dòng thẻ (hoặc bấm **↺ Đặt lại tiến độ** khi đang sửa thẻ).
* **Với toàn bộ bộ thẻ**: Bấm nút **↺ Đặt lại tất cả thẻ** ở đầu cửa sổ chi tiết Bộ thẻ để đưa tất cả các thẻ trong bộ về Ngày 1.
* **Ghi chú nháp (không cần ôn)**: Trong trang soạn ghi chú, bỏ tích **Ôn tập** ➔ ghi chú sẽ không xuất hiện trong danh sách "Hôm nay cần ôn" nữa. Tích lại thì ôn tiếp như cũ.

---

### 7. 📝 Sổ tay ghi chú – Chỉnh ảnh & Thu phóng trang giấy như Word
* **Chia trang như Word:** ghi chú hiển thị thành từng trang A4 tách rời, có số trang ở cuối mỗi trang; đoạn văn / bảng / ảnh sắp tràn trang tự sang trang sau, tiêu đề luôn đi cùng đoạn ngay dưới nó. Muốn quay về 1 trang cuộn liền: **🎨 Giấy & Font** ➔ **Hiển thị: 📜 Cuộn liền**.
* **Dán bảng giữ nguyên dạng bảng:** copy bảng từ ChatGPT / Claude / trang web / Word / Excel / Google Sheets rồi <kbd>Ctrl</kbd>+<kbd>V</kbd> vào ghi chú. Dùng nút "Copy" (ra chữ dạng `| cột | cột |`) cũng được – app tự đổi thành bảng. Trong bảng, <kbd>Tab</kbd> / <kbd>Shift</kbd>+<kbd>Tab</kbd> để sang ô sau / ô trước.
* **Công thức toán:** copy từ ChatGPT / Claude / Gemini / Wikipedia (bôi đen hoặc nút "Copy" ra chữ `$x^2$`, `$$…$$`, `\(…\)`, `\[…\]`) rồi dán – công thức hiện đúng như trên web. Tự viết công thức: nút **∑** trên thanh công cụ (gõ LaTeX, xem trước ngay). **Nhấp đúp** vào công thức để sửa / xóa.
* **Thanh công cụ:** *Tiêu đề ▾* (chữ thường / tiêu đề 1-2-3 / trích dẫn), *＋ Chèn ▾* (bảng, ảnh, công thức, khối code, đường kẻ), *📋 Mẫu ▾*. Trong bảng, <kbd>Tab</kbd> ở ô cuối cùng để thêm hàng.
* **Phím tắt (không cần mở thanh công cụ)** – bấm <kbd>Ctrl</kbd>+<kbd>/</kbd> hoặc nút **⌨️ Phím tắt** ở thanh dưới để xem đủ:
  * <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>1</kbd>/<kbd>2</kbd>/<kbd>3</kbd> tiêu đề, <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>0</kbd> chữ thường; <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>8</kbd> / <kbd>7</kbd> / <kbd>9</kbd> danh sách chấm / số / checklist.
  * <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd> gạch ngang, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>H</kbd> bôi màu, <kbd>Ctrl</kbd>+<kbd>\</kbd> xóa định dạng, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>E</kbd> công thức, <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>T</kbd> bảng, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> ẩn/hiện thanh công cụ.
  * Gõ nhanh đầu dòng: `# ` `## ` `### ` tiêu đề, `- ` danh sách chấm, `1. ` danh sách số, `[] ` checklist, `> ` trích dẫn, `---` + Enter đường kẻ, ```` ``` ```` + Enter khối code. Không muốn đổi thì bấm <kbd>Ctrl</kbd>+<kbd>Z</kbd> ngay sau đó.
* **Mẫu có sẵn (📋 Mẫu):** bảng theo dõi theo ngày, kế hoạch tuần, đọc paper, ghi chép Cornell, bảng so sánh.
  * **Bảng theo dõi theo ngày:** nhập các việc cần theo dõi (mỗi dòng 1 việc), chọn số ngày → bấm vào ô để tích, hàng cuối tự đếm số ngày đã xong, hàng hôm nay được tô màu. Hết ngày thì đặt con trỏ trong bảng rồi chọn lại mẫu này để **thêm ngày tiếp theo**.
* **Thu gọn thanh công cụ:** Bấm **▴ Thu gọn** cạnh tiêu đề ghi chú để ẩn thanh định dạng, trang giấy sẽ rộng hơn (vẫn in đậm/nghiêng/gạch chân được bằng <kbd>Ctrl</kbd>+<kbd>B</kbd> / <kbd>I</kbd> / <kbd>U</kbd>). Bấm **▾ Công cụ** để hiện lại. Kết hợp với **Toàn màn hình** để có chỗ viết rộng nhất.
* **Thu phóng trang giấy (Zoom Page):**
  * Ở góc dưới cùng bên phải của trang ghi chú (hoặc trong menu "🎨 Giấy & Font"), có thanh trượt thu phóng giống hệt Microsoft Word.
  * Bạn có thể kéo thanh trượt từ **50% – 200%**, hoặc bấm **[ − ] / [ + ]**, hoặc **gõ trực tiếp số % tùy ý** vào ô nhập liệu rồi ấn Enter.
  * Phím tắt tiện lợi: Giữ phím **<kbd>Ctrl</kbd> + Cuộn con lăn chuột** để phóng to / thu nhỏ trang giấy mượt mà.
* **Chỉnh kích thước ảnh theo ý muốn:**
  * Nhấp chuột vào bất kỳ bức ảnh nào trong bài ghi chú: Bốn góc và hai cạnh của ảnh sẽ hiện **các nút chấm tròn điều khiển (Resize Handles)**.
  * **Bấm giữ chuột vào góc dưới bên phải** (hoặc góc bất kỳ) và kéo chuột để thu to / nhỏ bức ảnh trực tiếp và mượt mà theo đúng ý muốn.
  * Bạn cũng có thể chọn nhanh các cỡ có sẵn: `30%`, `50%`, `75%`, `100%`, hoặc kéo thanh trượt cỡ ảnh, hoặc gõ trực tiếp số % vào ô nhập trên thanh công cụ ảnh.
* **Di chuyển vị trí ảnh dễ dàng:**
  * **Kéo thả chuột:** Nhấp giữ chuột vào ảnh và kéo đến vị trí mong muốn. Vạch sáng màu tím sẽ hiển thị chính xác vị trí ảnh sẽ đáp xuống.
  * **Nút bấm di chuyển:** Bấm nút **⬆️ Lên** hoặc **⬇️ Xuống** trên thanh công cụ ảnh để chuyển ảnh lên/xuống các đoạn văn.
  * **Cắt & Dán:** Bấm nút **✂️ Cắt** (hoặc phím <kbd>Ctrl+X</kbd>), nhấp chuột vào bất cứ dòng nào cần đặt ảnh rồi ấn <kbd>Ctrl+V</kbd> để dán ảnh vào ngay lập tức.
  * **Căn lề:** Căn trái (chữ bao quanh), Giữa dòng (độc lập), Căn phải, hoặc Cùng dòng (chạy theo chữ).

---

### 7b. ⏱️ Góc học tập – Bấm giờ, thống kê giờ học, nhạc YouTube, đọc nhanh giờ nghỉ
Mở **⏱️ Góc học tập** ở menu bên trái.
* **Bấm giờ:** chọn **🍅 Pomodoro** (học 25 phút – nghỉ 5 phút, cứ 4 phiên nghỉ dài 15 phút; đổi số phút ở **⚙️ Tùy chỉnh**) hoặc **⏱️ Bấm giờ tự do** (đếm tới khi bấm **Kết thúc**). Ghi tên môn ở ô *"Đang học gì?"* để xem thống kê theo môn. Phím <kbd>Space</kbd> = bắt đầu / tạm dừng.
* Đang bấm giờ thì có **đồng hồ nhỏ ở góc dưới menu trái** (dùng được ở mọi trang, bấm ⏸ để tạm dừng) và giờ hiện trên tên tab. **Tắt app khi đang bấm giờ → đồng hồ tự tạm dừng đúng lúc tắt** (thời gian tắt app không tính); mở lại bấm ▶ Tiếp tục. Tải lại trang (F5), hoặc còn tab MemoFlash khác đang mở, thì đồng hồ chạy tiếp. Pomodoro đã hết giờ trước lúc tắt thì vẫn được ghi đủ phiên. Giờ học luôn tính cho **đúng ngày đã học**: tạm dừng hôm nay, mai mới bấm Kết thúc vẫn tính cho hôm nay; mai học tiếp thì phần mới tính cho ngày mai.
* **Thống kê:** giờ học hôm nay / tuần này (từ thứ 2) / tháng này / tổng; biểu đồ 7 ngày, 30 ngày, 12 tháng; mục tiêu mỗi ngày + chuỗi ngày đạt mục tiêu. Cả Pomodoro lẫn bấm giờ tự do đều **cộng dồn ngay trong lúc đang học** (không phải đợi bấm Kết thúc); dưới đồng hồ có dòng *"Hôm nay đã học … · Môn: …"*. Phiên dưới 1 phút không tính. Học ngoài app thì bấm **＋ Thêm**; ghi nhầm thì bấm ✕ ở phiên đó.
* **Theo môn:** tên ghi ở ô *"Đang học gì?"* là môn học (không phân biệt hoa thường: "toán" = "Toán"). Đổi môn khi đang học (gõ xong bấm Enter hoặc bấm ra ngoài): phần đã học được lưu cho môn cũ, đồng hồ chạy tiếp và từ lúc đó tính cho môn mới. Bảng **Theo môn** xem giờ từng môn hôm nay / tuần / tháng / tất cả kèm %; bấm vào một môn (hoặc chọn ở ô **Tất cả môn ▾**) để xem riêng tổng giờ và biểu đồ của môn đó.
* **🗓️ Kế hoạch:** tab **Hôm nay** / **Tuần này** – ghi việc cần làm (môn, ước tính mấy 🍅 nếu muốn), tích ✓ khi xong; việc chưa xong **tự chuyển sang hôm sau / tuần sau** (có nhãn ⏳). Bấm **▶** ở một việc → đồng hồ chạy luôn với đúng môn đó và giờ học được cộng vào việc ấy (`⏱ 45p / 🍅×3`). Tab **🎯 Mục tiêu**: mục tiêu dài hạn có hạn (vd ngày thi) → app đếm ngược số ngày, bấm ＋ / − để cập nhật % tiến độ. Bấm đúp vào chữ để sửa; xóa nhầm thì Hoàn tác.
* **📜 Nguyên tắc của tôi:** tự đặt nguyên tắc (hoặc bấm gợi ý), mỗi ngày tích ô nếu đã giữ được; 7 chấm = 7 ngày gần nhất (bấm chấm của ngày trước để tích bù), 🔥 = số ngày giữ liên tục. Dưới đồng hồ luôn nhắc 1 nguyên tắc (mỗi ngày một câu). Nút ↑ để xếp nguyên tắc quan trọng lên đầu.
* **📺 Nhạc / video:** dán link YouTube (video, playlist, live) ➔ video mở trong **khung nổi** – kéo đi đâu cũng được, đổi cỡ, thu gọn chỉ còn tiếng, và vẫn chạy khi chuyển sang Học ngay / Ghi chú. Có sẵn vài kênh lofi / jazz / tiếng mưa để nghe khi học. (Video nào chủ kênh không cho phát ở trang khác thì bấm ↗ để mở trên YouTube.)
* **Câu nói truyền động lực** đổi mỗi 1,5 phút (tiếng Việt có sẵn, tiếng Anh lấy mới liên tục từ mạng).
* **☕ Đọc nhanh giờ giải lao – 📰 Bài đọc AI:** tin bài mới nhất từ các báo (Genk, Tuổi Trẻ, VnExpress, Dân trí, Thanh Niên; chọn **English news** để đọc The Verge, MIT Technology Review, ScienceDaily, BBC…). 8/10 bài về AI, thỉnh thoảng có bài khoa học, sức khỏe, giáo dục; ưu tiên bài hữu ích kiểu *"Cách…"*, *"Vì sao…"*; bài đã đọc không hiện lại. Bấm tiêu đề hoặc **Đọc bài đầy đủ ↗** để mở bài gốc. Ngoài ra có "Ngày này năm xưa". Vào giờ nghỉ của Pomodoro app tự mở sẵn một bài.
* Giờ học được lưu chung trong file dữ liệu `memoflash_data.json` (sao lưu, xuất dữ liệu như bình thường). Bấm giờ và thống kê dùng được khi không có mạng; video, câu nói tiếng Anh, bài đọc cần có mạng (bài đọc cần mở app bằng `MemoFlash.vbs` – server MemoFlash đọc tin hộ trình duyệt).

---

### 7c. 💰 Chi tiêu – theo dõi tiền đã tiêu
Mở **💰 Chi tiêu** ở menu bên trái.
* **Ghi một khoản:** gõ số tiền kiểu viết nhanh – `35k`, `2k5`, `1tr2` (= 1.200.000), `1.500k`, `150.000`, `30k+15k`, `50 nghìn đồng` (bên dưới hiện ngay số tiền app hiểu, vd `= 35.000 ₫`) ➔ chọn danh mục (Ăn uống, Đi lại, Học tập, Mua sắm, Giải trí, Hóa đơn, Sức khỏe, Khác) ➔ ghi chú nếu muốn ➔ <kbd>Enter</kbd> (hoặc <kbd>Ctrl</kbd>+<kbd>S</kbd>). Quên ghi hôm qua thì đổi ô ngày (không chọn được ngày tương lai).
* **Xem:** tổng **Hôm nay / Tuần này / Tháng này**; từng tháng (bấm ‹ › để xem tháng trước) có tổng, trung bình mỗi ngày, so với cùng kỳ tháng trước, chia theo danh mục kèm %; bấm vào một danh mục để chỉ xem các khoản đó.
* **Ngân sách mỗi tháng** (vd `5tr`): thanh xanh → cam → đỏ khi gần / vượt ngân sách, kèm số tiền còn lại và gợi ý mỗi ngày nên tiêu tối đa bao nhiêu.
* **Sửa / xóa:** bấm ✎ hoặc ✕ ở từng khoản; xóa nhầm thì bấm **↩ Hoàn tác**.
* Chi tiêu lưu chung trong file dữ liệu `memoflash_data.json` (sao lưu, xuất / nhập dữ liệu như bình thường), không cần mạng.

---

### 8. 👥 Chia sẻ bộ từ vựng cho bạn bè
Nếu bạn muốn chia sẻ bộ từ vựng bạn đã tạo cho người khác:
1. Vào mục **Cài đặt** (Settings) ở menu bên trái.
2. Tại phần **💾 Dữ liệu**, bấm nút **Xuất dữ liệu** ➔ Trình duyệt sẽ tải về 1 file `.json`.
3. Gửi file `.json` này qua Zalo / Facebook / Telegram cho bạn bè.
4. Bạn của bạn chỉ cần mở MemoFlash của họ lên ➔ Vào **Cài đặt** ➔ Bấm **Nhập dữ liệu** và chọn file bạn gửi là toàn bộ từ vựng của bạn sẽ xuất hiện trên máy họ!

> ⚠️ **Lưu ý:** "Nhập dữ liệu" sẽ **THAY THẾ toàn bộ** deck, thẻ và ghi chú đang có trên máy đó (chỉ có 15 giây để bấm **Hoàn tác**). Hãy dùng trên máy chưa có dữ liệu, hoặc khi chuyển sang máy mới / khôi phục bản sao lưu.

---

### 9. 🛟 Lỡ tay xóa? Sao lưu & Hoàn tác
* Sau khi xóa thẻ, deck, ghi chú hoặc ảnh trong ghi chú sẽ có vài giây để bấm **↩ Hoàn tác** ngay trên thông báo.
* Khi chạy bằng `MemoFlash.vbs`, app **tự sao lưu mỗi ngày** (giữ 14 ngày gần nhất) vào thư mục `Documents\MemoFlash\backups\`. Muốn quay lại bản cũ: **Cài đặt** ➔ **Nhập dữ liệu** ➔ chọn file trong thư mục đó.
* **Ảnh trong ghi chú được lưu riêng** thành file ở `Documents\MemoFlash\images\` (giữ nguyên chất lượng; ảnh trùng chỉ lưu 1 lần) → mỗi lần tự lưu rất nhẹ. Ảnh không còn ghi chú / bản sao lưu nào dùng sẽ được dọn sau 7 ngày.
* **Chuyển sang máy khác:** copy **cả thư mục** `Documents\MemoFlash` (có thư mục `images`), hoặc dùng **Cài đặt ➔ Xuất dữ liệu** – file xuất ra chứa đủ ảnh.
* **Ghi chú bị mất ảnh** (lỡ Ctrl+Z, bôi đen xóa cả đoạn...): app hiện cảnh báo kèm nút **↩ Lấy lại ảnh**. Ngoài ra, mỗi khi một ghi chú bị bớt ảnh, app giữ thêm một bản sao `memoflash_truoc_khi_mat_anh_...json` (10 bản gần nhất) trong thư mục `backups`.

---

### ⌨️ BẢNG TỔNG HỢP PHÍM TẮT TIỆN LỢI

| Phím tắt | Chức năng |
| :---: | :--- |
| <kbd>Space</kbd> | Lật thẻ flashcard xem đáp án |
| <kbd>P</kbd> hoặc <kbd>A</kbd> | Nghe phát âm tiếng Anh chuẩn bản xứ |
| <kbd>Alt</kbd> + <kbd>P</kbd> | Nghe phát âm ngay khi đang gõ chữ trong ô đáp án |
| <kbd>←</kbd> / <kbd>→</kbd> | Lùi về thẻ trước / Chuyển sang thẻ kế tiếp |
| <kbd>1</kbd>, <kbd>2</kbd>, <kbd>3</kbd>, <kbd>4</kbd> | Đánh giá mức độ nhớ: Quên, Khó, Tốt, Dễ (Trắc nghiệm: chọn đáp án) |
| <kbd>Enter</kbd> | Gõ từ: nộp đáp án, nhấn lần nữa để sang thẻ sau · Trắc nghiệm: câu tiếp theo |
| <kbd>E</kbd> | Sửa thẻ đang học |
| <kbd>Ctrl</kbd> + <kbd>Enter</kbd> | Lưu thẻ & thêm tiếp (khi đang soạn thẻ) |
| <kbd>Ctrl</kbd> + <kbd>S</kbd> | Lưu ngay (ghi chú / thẻ đang soạn) |
| <kbd>Esc</kbd> | Đóng hộp xác nhận; thoát toàn màn hình |
| <kbd>?</kbd> | Xem bảng gợi ý phím tắt nhanh |

---
*Chúc bạn có những giờ phút học từ vựng thật hứng khởi và hiệu quả cùng MemoFlash!* 🚀
