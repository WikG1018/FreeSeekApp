# FreeSeek · Panduan pengguna

[FreeSeek](../locales/id/README.md) · [Buka di web](https://wikg1018.github.io/FreeSeekApp/) · [Panduan](https://wikg1018.github.io/FreeSeekApp/id/#guides) · [Bahasa lain](../README.md#languages)

## Unduh FreeSeek

Pilih APK untuk Android atau pemasang x64 untuk Windows. Versi web membutuhkan penyedia yang mengizinkan koneksi dari peramban. [Semua versi dan nilai verifikasi](https://github.com/WikG1018/FreeSeekApp/releases/latest)

Di iPhone atau iPad, buka versi web di Safari lalu pilih Tambah ke Layar Utama dari menu Bagikan. Gunakan ikon yang sama untuk membuka kembali aplikasi. Ekspor ZIP sebelum berpindah peramban.

> Versi web menyediakan 13 bahasa. Paket instalasi v3.5.6 untuk Android dan Windows masih menggunakan bahasa Mandarin sederhana atau bahasa Inggris.

## Bahasa aplikasi

Buka **Pengaturan → Tampilan dan bahasa → Bahasa aplikasi** di web, lalu cari Bahasa Indonesia. Sambungkan perangkat ke internet saat pertama kali mengganti bahasa. Pilih **Gunakan bahasa sistem** untuk kembali mengikuti perangkat. Pesan lama tetap dalam bahasa asalnya. Jika ingin jawaban dalam bahasa Indonesia, sampaikan di obrolan.

## Menyiapkan kunci API DeepSeek di FreeSeek

Kunci belum diperlukan jika Anda hanya ingin membaca riwayat. Untuk mengirim pesan, gunakan akun API DeepSeek Anda sendiri.

1. **Buat kunci** Masuk lewat tautan resmi di bawah dan buat kunci di API Keys. Simpan secara pribadi. Jangan menampilkannya di obrolan atau tangkapan layar.
2. **Verifikasi sambungan** Buka “Pengaturan → Layanan API”, pilih DeepSeek, tempel kunci, lalu ketuk “Verifikasi dan simpan”.
3. **Uji dengan pesan singkat** Buka percakapan baru dan minta “Jawab ya saja”. Periksa pemakaian di platform resmi.
4. **Jika gagal** Periksa kunci dan saldo API. Jika hanya versi web yang bermasalah, coba aplikasi Android atau Windows untuk memeriksa batasan peramban.

DeepSeek menangani pengisian saldo dan tagihan. Verifikasi dan pesan uji juga dapat memakai saldo API.

[Lihat langkahnya](https://wikg1018.github.io/FreeSeekApp/id/guides/deepseek-api-key/) · [Buat kunci DeepSeek](https://platform.deepseek.com/api_keys) · [Lihat pemakaian API](https://platform.deepseek.com/usage) · [Tarif DeepSeek](https://api-docs.deepseek.com/quick_start/pricing/)

Untuk layanan yang kompatibel dengan API OpenAI, buka **Pengaturan → Layanan API → Konfigurasi API lanjutan**. Masukkan alamat layanan, kunci, dan ID model lalu pilih **Uji model**. Jika hanya versi web yang gagal, periksa apakah penyedia mengizinkan permintaan peramban dari situs ini.

## Melanjutkan obrolan saat batas penggunaan DeepSeek tercapai

Ekspor percakapan dari aplikasi resmi lalu lanjutkan melalui akun API Anda. Batas akun awal tetap berlaku.

1. **Simpan ZIP asli** Buka pengaturan pengelolaan data di aplikasi resmi DeepSeek dan minta ekspor riwayat. Simpan ZIP tanpa mengekstraknya.
2. **Buka di FreeSeek** Pilih ZIP di “Pengaturan → Manajemen data → Impor riwayat obrolan”. Biarkan aplikasi terbuka saat mengimpor arsip besar.
3. **Periksa duplikat** Judul yang sama belum tentu berarti percakapan sama. Jika ada konflik, bandingkan waktu perubahan dan pilih versi perangkat atau cadangan sebelum menggabungkan.
4. **Kembali ke adegan terakhir** Cari nama tokoh di bilah samping dan periksa jawaban terakhir. Verifikasi kunci di “Pengaturan → Layanan API”. Lampirkan kembali berkas asli jika tidak disertakan dalam ekspor.

   > Apa dua petunjuk yang belum terjawab di bab sebelumnya? Tunggu saya memilih satu sebelum menulis adegan berikutnya.

Impor dan pembacaan dilakukan di perangkat. Saat Anda mengirim pesan, konteks terkait dikirim ke penyedia dan dihitung sebagai penggunaan API.

[Lihat langkahnya](https://wikg1018.github.io/FreeSeekApp/id/guides/import-deepseek/) · [Tarif DeepSeek](https://api-docs.deepseek.com/quick_start/pricing/)

## Mencari pesan dan meringkas obrolan panjang

Ketik potongan kalimat di bilah samping, lalu pilih hasilnya untuk membuka pesan itu. Untuk mencari gambar, aktifkan **Cari** dan jelaskan gambar yang Anda inginkan. Anda juga bisa memotong foto sebelum mengirimnya. Layanan pencarian akan menerima teks pencarian atau gambar yang dipilih.

Buka menu obrolan di bilah samping dan pilih **Ringkas dan kompres konteks**. Di **Rentang ringkasan**, pertahankan beberapa pesan terakhir secara utuh atau tentukan bagian yang akan diringkas kali ini. Pembuatan ringkasan memakai kuota model. Teks asli tetap di perangkat. Jika satu bagian gagal diringkas, FreeSeek mempertahankan teksnya dan melanjutkan ke bagian berikutnya.

Di **Pengaturan → Memori & Agen**, Anda dapat memeriksa preferensi yang disimpan, mematikan pengelolaan otomatis, atau menghapus ingatan tertentu. Catatan yang relevan dengan pertanyaan dapat dikirim ke model.

Di komputer, buka **Pengaturan → Memori (eksperimental)**. Koneksi khusus yang baru ditambahkan belum memiliki akses ke memori. Beri izin untuk setiap koneksi di **Detail memori**. Mulai tugas Agen dari ponsel. Di komputer Anda dapat melihat riwayat tugas dan hasil yang sudah diimpor.

## Mendengarkan cerita DeepSeek dengan Xiaomi MiMo

Coba dialog pendek dua tokoh dahulu. Periksa bahasa, pelafalan, dan pembagian suara sebelum mendengarkan seluruh bab.

1. **Pilih mode baca** Di “Pengaturan → Preferensi obrolan → Mode baca”, pilih “Suara karakter”. DeepSeek tetap bisa dipakai untuk menulis.
2. **Hubungkan MiMo** Buka “Layanan suara” dan pilih Xiaomi MiMo. Untuk kunci dari tautan di bawah, pilih API bayar sesuai penggunaan. Koneksi tersimpan juga bisa dipakai.
3. **Dengarkan satu adegan** Coba suara narator dan pemeran utama, lalu simpan. Kirim contoh di bawah dan ketuk “Bacakan” pada jawaban.

   > Di mercusuar, Mina bertanya kepada Leo siapa penulis surat itu. Tulis dua kalimat untuk masing-masing tokoh, tandai siapa yang bicara, lalu tambahkan satu kalimat narasi.
4. **Satukan nama panggilan** Buka daftar tokoh di atas percakapan dan tambahkan nama panggilan sebagai alias. Ubah deskripsi suara jika perlu dan dengarkan lagi.

Layanan suara menerima teks dan petunjuk suara. Dukungan bahasa berbeda menurut model. Penulisan dan pembuatan suara bisa dikenai biaya terpisah.

[Lihat langkahnya](https://wikg1018.github.io/FreeSeekApp/id/guides/mimo-tts/) · [Buat kunci Xiaomi](https://platform.xiaomimimo.com/#/console/api-keys) · [Tarif MiMo](https://mimo.mi.com/docs/en-US/price/pay-as-you-go)

## Menyinkronkan obrolan Android dan Windows

Buka “Pengaturan → Manajemen data → Sinkronisasi perangkat” di kedua perangkat. Jika hanya ingin memindahkan data sekali, Anda juga bisa memakai ZIP.

1. **Di Wi-Fi yang sama** Aktifkan “Jaringan lokal” di kedua perangkat. Pilih “Mulai sinkronisasi” di satu perangkat dan “Gabung” di perangkat lain. Pindai atau tempel kode dan cocokkan angkanya.
2. **Di jaringan berbeda** Di “Penyimpanan awan saya”, masukkan alamat HTTPS WebDAV, akun, dan kata sandi aplikasi. Tautan berbagi dan laman pengelolaan NAS tidak bisa menggantikan alamat WebDAV.
3. **Buat kata sandi terpisah** Gunakan kata sandi sinkronisasi sekurangnya 10 karakter untuk mengenkripsi salinan. Pakai kata sandi yang sama di kedua perangkat. Jika hilang, salinan tidak dapat dibuka.
4. **Periksa jawaban terakhir** Untuk layanan awan, pilih “Sinkronkan sekarang” di setiap perangkat secara bergantian. Periksa juga lampiran. Sinkronisasi otomatis perlu satu transfer yang berhasil. Di jaringan lokal, kedua perangkat harus saling percaya.

Sinkronisasi awalnya nonaktif. Perubahan di kedua sisi disimpan sebagai dua versi. Penghapusan hanya berlaku di perangkat tersebut. Atur kunci API secara terpisah. Penyedia penyimpanan mungkin mengenakan biaya.

[Lihat langkahnya](https://wikg1018.github.io/FreeSeekApp/id/guides/sync-android-windows/)

## Sebelum berganti perangkat

Buka **Pengaturan → Manajemen data → Ekspor semua obrolan**, lalu simpan ZIP di tempat aman di luar perangkat. Di perangkat baru, buka **Pengaturan → Manajemen data → Impor riwayat obrolan** dan pilih ZIP tanpa mengekstraknya. Pastikan jawaban terbaru dan lampiran bisa dibuka sebelum menghapus data lama. Masukkan kembali kunci API di perangkat baru.

Versi web mendukung sinkronisasi manual melalui WebDAV jika server mengizinkan akses dari situs. Untuk memasangkan perangkat di jaringan lokal, gunakan aplikasi Android atau Windows. Kendali atas aplikasi lain hanya tersedia di Android.

## Menyiapkan acara klub buku dengan Agent di ponsel

Mulai dari rencana. Periksa waktu dan tempat, lalu minta undangan, susunan acara, dan daftar pendaftaran.

1. **Aktifkan Agent di Android** Buka “Pengaturan → Memori & Agen” dan aktifkan “Tampilkan pilihan mode Agen”. Pilih Agent di obrolan baru dengan model yang mendukung pemanggilan alat.
2. **Tinjau rencana** Pilih “Rencana” dan kirim contoh berikut. Sesuaikan durasi dan kolom pendaftaran. Setelah cocok, pilih “Jalankan rencana”.

   > Siapkan pertemuan klub buku hari Sabtu pukul empat sore di toko buku tepi sungai. Buat undangan HTML, agenda satu jam, dan CSV berisi nama panggilan dan judul buku saja. Tunjukkan rencananya dahulu.
3. **Ikuti proses** Lihat rencana di atas kolom pesan dan buka tiap langkah di jawaban untuk melihat detailnya. Jika Agent bertanya, tandai pilihan Anda lalu kirim.
4. **Periksa berkas** Buka undangan, cek waktu dan tempat, jumlah durasi, serta kolom pendaftaran. Simpan berkas asli sebelum membagikannya.

Agent awalnya nonaktif. Satu tugas dapat memanggil model beberapa kali. Contoh ini tidak memerlukan izin mengendalikan aplikasi lain. Pasang lingkungan eksekusi hanya jika membutuhkan Python atau Node.js.

[Lihat langkahnya](https://wikg1018.github.io/FreeSeekApp/id/guides/mobile-agent/)

## Di mana obrolan disimpan?

Secara bawaan, obrolan dan lampiran tersimpan di perangkat ini. Saat Anda mengirim pesan, penyedia menerima isi yang diperlukan untuk menjawab. Anda bisa mengekspor ZIP atau mengaktifkan sinkronisasi.

## Pemakaian dan biaya

Angka dalam aplikasi adalah perkiraan. Biaya pembuatan teks dan suara bisa berbeda. Periksa tarif model suara sebelum mendengarkan satu bab penuh. [Lihat tarif MiMo](https://mimo.mi.com/docs/en-US/price/pay-as-you-go)

## Jika foto gagal diunggah di iPhone

Tanda 2/2 menunjukkan versi kedua jawaban. Jika ada peringatan bahwa obrolan belum tersimpan, ketuk **Cadangkan obrolan belum tersimpan** dan simpan ZIP di aplikasi File sebelum meninggalkan halaman. Pertahankan data situs Safari dan ikon di Layar Utama. Jika berkas asli tidak bisa dibaca, pilih ulang foto dengan tombol +. Jika penyedia menolak unggahan, periksa izin dan batas berkas.

Jika masalah berlanjut, pilih **Pengaturan → Tentang FreeSeek → Simpan diagnostik ke berkas**. Sertakan waktu kejadian, versi, dan langkah untuk mengulang masalah. Periksa berkas sebelum membagikannya. Jangan memublikasikan kunci, foto, atau isi obrolan. [GitHub Issues](https://github.com/WikG1018/FreeSeekApp/issues)

FreeSeek adalah aplikasi independen berbasis chat-demo dari DeepSeek dan tidak berafiliasi dengan DeepSeek. [DeepSeek chat-demo](https://github.com/deepseek-ai/chat-demo) · [MIT](https://github.com/WikG1018/FreeSeekApp/blob/master/LICENSE)
