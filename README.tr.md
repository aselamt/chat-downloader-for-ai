# Yapay Zekâ Sohbet İndirici (Chat Downloader for AI)

[English](README.md)

Yapay zekâ sohbetlerinizi PDF, Word, Markdown, HTML, TXT, CSV, JSON, EPUB, JSONL, Notion paketi, Prompts veya Code olarak kendi cihazınıza kaydeden bir Chrome eklentisi (Manifest V3). ChatGPT'yi (ekler ve toplu indirme ile), [Claude, DeepSeek, Grok, Qwen, Mistral ve Perplexity](#toplu-indirme-destekleyen-diğer-siteler)'yi (toplu indirme ve güvenli doğrudan HTTPS ek denemeleriyle), [Gemini, Google AI Mode ve Antigravity](#sayfadan-okunan-siteler)'yi (açık konuşma ve toplu DOM yakalama) destekler. Ayrıca `optional_host_permissions` ile Copilot, Google AI Studio, Poe, HuggingChat `/chat`, OpenRouter `/chat` ve Kimi için isteğe bağlı yakalama ve AI Studio / OpenRouter için çevrimdışı yerel JSON içe aktarma bulunur. Tarayıcının yan panelinde çalışır. Geliştirici sohbetlerinizi almaz. İzleme yoktur.

![Yan panel](store/screenshot-1-tr.png)

> Eklenti desteklenen sitelerin hiçbirinin sahibiyle bağlantılı değildir; ürün adları sahiplerinin markalarıdır. Resmî olmayan dahili uç noktalara ve sayfa yapılarına dayanır; bunlar haber verilmeden değişebilir. **ChatGPT dışındaki sitelerin desteği taklit sayfa ve API'lerle test edildi; canlı sitelerde denenmedi.**

## Toplu indirme destekleyen diğer siteler

Claude, DeepSeek, Grok, Qwen, Mistral ve Perplexity, zaten açık olan oturumunuzla her sitenin kendi dahili API'sinden okunur. Açık sohbet, tüm sohbetler, sohbet seçme, mesaj seçimi, tüm biçimler ve artımlı yedek çalışır. Ek dosyalar indirilmez; adları (Claude'da çıkarılmış metinleri de) yazılır.

| Site | Sohbet adresi |
|---|---|
| Claude | `claude.ai/chat/…` |
| DeepSeek | `chat.deepseek.com/a/chat/s/…` |
| Grok | `grok.com/c/…` |
| X üzerinde Grok | `x.com/i/grok?conversation=…` |
| Qwen | `chat.qwen.ai/c/…` |
| Mistral (Le Chat) | `chat.mistral.ai/chat/…` veya `/work/…` |
| Perplexity | `www.perplexity.ai/session/…` veya `/search/…` |

Bu API'lerin hiçbiri belgelenmiş değildir. Uyarlamalar açık kaynak dışa aktarma araçlarının kullandığı istek ve yanıt yapılarına göre yazıldı ve **canlı sitelerde denenmedi**; site farklı davranırsa hata iletisi alırsınız veya içerik eksik kalabilir. Dosyayı sohbetle karşılaştırın.

## Sayfadan okunan siteler

Konuşmayı açın, yan paneli açıp **İndir**'e basın. Sağ tık menüsü de çalışır.

| Site | Adres | Ne okunur |
|---|---|---|
| Gemini | `gemini.google.com/app/…` | Açık sohbet; eklenti eski mesajları yüklemek için en üste kaydırır. |
| Google AI Mode | `www.google.com/search?udm=50…` (`google.com.tr` gibi ülke alan adları desteklenmez) | Sayfadaki konuşma: sorularınız, cevaplar ve kaynak bağlantıları. |
| Web'de Antigravity | `antigravity.google.com` | Açık sohbet. Eklenti eski mesajları yüklemek için sohbeti kaydırır; bitene kadar sekme önde kalmalı. |

- Açık sohbeti veya kenar çubuğunda bulunan sohbetleri sırayla kaydedebilirsiniz. Sekmeyi açık tutun. Ekler, galeri ve sayfadaki düğme kullanılamaz.
- Tüm biçimler, mesaj seçimi, Obsidian modu ve klasöre kaydetme çalışır. JSON, sitenin ham verisi değil, okunan metindir.
- Kapalı duran düşünme ve araç adımları alınmaz. Cevaplardaki görseller indirilmez.
- Sitelerin sayfa yapısı değişirse okuma bozulabilir veya eksik kalabilir. Bu destek taklit sayfalarla test edildi; canlı sitelerde test edilmedi.

## Kurulum (geliştirici modu)

1. Bu depoyu indirin veya klonlayın.
2. `chrome://extensions` adresini açın ve sağ üstten **Geliştirici modu**'nu açın.
3. **Paketlenmemiş öğe yükle**'ye tıklayın ve içinde `manifest.json` bulunan klasörü seçin.

Chrome 120 veya üstü gerekir.

## Kullanım

1. Desteklenen bir sitede sohbet açın (chatgpt.com'da adres `/c/…` ya da `/share/…` olmalı).
2. Eklenti simgesine tıklayın veya **Alt+Shift+D**'ye basın. Yan panel açılır ve açık kalır.
3. Kapsamı seçin:
   - **Açık sohbet:** İsterseniz **Yalnızca seçtiğim mesajlar** ile mesajları tek tek işaretleyin.
     - Shift+tık bir aralığı seçer.
     - "Yalnızca cevaplar" ve "Yalnızca sorularım" kısayolları vardır.
   - **Tüm sohbetler:** Ekler indirilmez; galeri açıksa görseller yine eklenir. Arşivlenmiş ve proje sohbetleri dahildir.
   - **Sohbet seç:** Listede arayın. Proje / projesiz / arşivlenmiş / GPT ve tarih aralığı filtreleriyle süzüp istediklerinizi işaretleyin.
4. Biçimleri ve seçenekleri belirleyip **İndir**'e basın. İlerleme yan panelde ve sayfanın sağ altında görünür; **İptal** ile durdurabilirsiniz.

Yan panel dışında iki yol daha var:
- Sohbet başlığında **Paylaş** düğmesinin yanında bir **İndir** düğmesi bulunur. Son ayarlarla indirir; **Gelişmiş** bölümünden kapatılabilir.
- chatgpt.com'da sağ tık menüsünde üç komut bulunur: "Bu sohbeti indir", "Açık sohbeti indir" ve "Sohbet İndir panelini aç".

## Biçimler ve seçenekler

| Seçenek | Ne yapar |
|---|---|
| Markdown | Formüller `$…$` / `$$…$$` olarak, kaynaklar dipnot (`[^1]`) olarak yazılır. |
| HTML | ChatGPT görünümündedir. Formüller MathML ile çizilir, kod kopyalanabilir. Toplu dışa aktarmada `index.html` oluşturulur; sol panelde tüm sohbetler ve arama bulunur. |
| PDF | Yeni sekmede yazdırma penceresi açılır (Standart, Sıkı, Kitap düzeni); hedef olarak **PDF olarak kaydet**'i seçin. Görseller gömülüdür, sunucu kullanılmaz. Birden çok sohbet tek PDF'e girer, her biri yeni sayfada başlar. |
| Word (.docx) | Başlıklar, listeler, tablolar, kod, bağlantılar ve görseller dahildir. Formüller LaTeX metni olarak yazılır. |
| EPUB / JSONL / Notion / Prompts / Code | Geçerli EPUB e-kitap, satır başına JSONL mesajı, Notion içe aktarma paketi, yalnız kullanıcı soruları (Prompts) ve güvenli kod dosyaları çıkarımı. |
| İndirme yöneticisi ve gizlilik | Önizleme/tahmin, duraklat/devam et/hatalıları tekrarla, parçalı ZIP hedef boyutu (MiB), profiller, geçmiş, isteğe bağlı zamanlanmış ZIP yedek (`alarms`; yalnız açık API sekmesi), kalıp tabanlı maskeleme (ad/adres/özel sırları algılamaz, çıktıyı kontrol edin) ve Web Crypto parolalı `.csi` arşivleri. |
| CSV | Her mesaj bir satır (Excel ile açılır). |
| İçindekiler ekle | Sorularınızın listesini belgenin başına koyar (Markdown, HTML, TXT, PDF, Word). |
| Dosya adı (Gelişmiş) | Tek sohbet için kalıp: `{title}`, `{date}`, `{site}`, `{id}`. |
| TXT / JSON | TXT düz metindir. JSON, sunucunun ham verisidir ve tüm dalları içerir. |
| Ekleri de indir | Yüklenen dosyalar, görseller ve ChatGPT'nin ürettiği dosyalar eklenir. `sandbox:` bağlantıları ZIP'teki dosyaya çevrilir. |
| Görsel galerisi | Üretilenler dahil tüm görselleri `gallery.html` sayfasında toplar. |
| Obsidian uyumlu Markdown | YAML frontmatter ekler (başlık, kaynak bağlantısı, tarihler, model, etiket). Not adı sohbet başlığı olur. |
| Araç ve akıl yürütme adımları | Kod çalıştırma, web araması ve düşünme özetlerini ekler. |
| Yalnızca değişen sohbetler | "Tüm sohbetler" ve "Sohbet seç" kapsamında, son yedekten beri güncellenmeyen sohbetler atlanır. |
| Kaydetme yeri: Klasör | ZIP yerine seçtiğiniz klasöre (ör. Obsidian kasası) yazar. `assets/archive.json` ile önceki yedeklerle birleşir ve dizinleri günceller. İşlem sürerken yan panel açık kalmalı. |

Canvas belgeleri, Deep Research ve web kaynakları (dipnot olarak) ve üretilen görseller her biçimde korunur. Paylaşım bağlantılarında API yanıt vermezse ekrandaki mesajlar okunur; bu durumda yalnızca metin alınır.

## Çıktı yapısı

- **Tek dosya:** Tek sohbet, tek biçim seçilmiş ve ek yoksa yalnızca o dosya iner.
- **ZIP:** Diğer durumlarda bir ZIP iner. İçinde şunlar bulunur:
  - `conversation.*`
  - `attachments/`
  - `gallery.html`
  - `download-report.json`
  - `README.txt`
- **Toplu dışa aktarma ve klasöre kaydetme:**
  - `chats/<tarih>-<başlık>-<id>/…`
  - `index.md` ve `index.html`
  - `assets/chats.js`
  - `assets/archive.json` (yalnızca klasör modunda)
  - `gallery.html`

## Diller

Arayüz tarayıcı diline göre seçilir: Türkçe, English, Deutsch, Español, Français, Italiano, Português (Brasil), Русский, 日本語, 简体中文.

## Sınırlar

- ChatGPT'nin dahili uç noktaları değişebilir. Projeler resmî olmayan bir uç noktadan okunur; okunamazsa sessizce atlanır. İndirme raporunu sohbetle karşılaştırın.
- Sayfadaki "İndir" düğmesi ChatGPT'nin "Paylaş" düğmesinin yanına yerleşir; arayüz değişirse görünmeyebilir. Sağ tık menüsü ve yan panel çalışmaya devam eder.
- Süresi dolmuş veya silinmiş ekler indirilemez. ZIP dosyaları 4 GB (ZIP32) ve tarayıcı belleğiyle sınırlıdır.

## Gizlilik

Geliştirici sohbetlerinizi veya kullanım verilerinizi almaz. Chrome desteklenen sayfaları okur ya da hizmetlere ve dosya sunucularına doğrudan bağlanır. İsteğe bağlı zamanlanmış yedekler, oturum açılmış bir sekmede otomatik çalışır ve şifresiz ZIP oluşturur. İzleme veya reklam yoktur. `alarms` izni yalnız isteğe bağlı zamanlanmış ZIP yedekleri (açık, oturum açılmış API sekmesi gerekir) içindir; `optional_host_permissions` kapsamındaki sitelere yalnız siz "İzin ver ve açık sohbeti indir" düğmesine bastığınızda tek site bazında izin istenir. 3.x sürümünden güncellemede yeni site izinleri onaylanana kadar Chrome eklentiyi devre dışı bırakır. Ayrıntılar: [Gizlilik politikası](https://aselamt.github.io/chat-downloader-for-ai/privacy.html?lang=tr).

Testler gerçek hesap verisi kullanmadan taklit (mock) sayfalar ve API'lerle çalışır; geçici sertifika ve Chrome profili özel bir geçici dizinde tutulmalıdır. Canlı site davranışları (ChatGPT dışındaki siteler ve isteğe bağlı adaylar) CI testlerinde doğrulanmaz.

## Geliştirme

Geliştirme belgeleri İngilizcedir: [README.md → Development](README.md#development).

## Lisans

[MIT](LICENSE). Pakette [KaTeX](https://katex.org) 0.19.0 bulunur (MIT, `vendor/KATEX-LICENSE.txt`).
