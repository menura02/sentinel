[Belgeler](../README.md) › Türkçe tanıtım

# Sentinel nedir, nasıl çalışır?

Bu sayfa projeyi hiç bilmeyen biri için yazıldı ve teknik bilgi gerektirmez. Ayrıntılı belgeler İngilizcedir; hangisinin neyi anlattığı [sayfanın sonunda](#ayrıntılı-belgeler).

## Tek cümleyle

Sentinel web sitelerini günün her saati izler; bir site çöktüğünde ya da hacklendiğine dair bir işaret gördüğünde sana haber verir.

## Hangi sorunu çözüyor?

| Ne olur? | Genelde ilk kim fark eder? | Sentinel ne yapar? |
|---|---|---|
| Site gece çöker | müşteriler | telefonuna bildirim gönderir, düzelene kadar hatırlatır |
| Gece yedeği sessizce çalışmayı bırakır | yedek gerekene kadar hiç kimse | beklenen sinyal gelmeyince uyarır |
| Biri sayfaya kart bilgisi çalan bir script ekler | banka | sayfa yeni bir yerden kod yüklediğinde uyarır |
| Parola içeren bir dosya herkese açık kalır | saldırganlar | her gün kontrol eder, hangi dosya olduğunu söyler |
| SSL sertifikası ya da alan adının süresi dolmak üzeredir | ziyaretçiler | önceden uyarır |

## Nasıl çalışır?

```mermaid
flowchart LR
    saat([Her dakika]) --> bak[Sırası gelen<br/>sitelere bak]
    bak --> kiyas[Normal haliyle<br/>karşılaştır]
    kiyas --> sorun{{Sorun var mı?}}
    sorun -- hayır --> kaydet[Sonucu kaydet]
    sorun -- evet --> emin{{Tekrar bakınca da<br/>var mı?}}
    emin -- hayır --> kaydet
    emin -- evet --> haber[Sana haber ver]
    haber --> kaydet
    kaydet --> goster[Panel, raporlar<br/>ve durum sayfası]
```

Sentinel sitelere **dışarıdan**, bir ziyaretçinin ya da saldırganın göreceği gibi bakar. İzlenen siteye hiçbir şey kurulmaz.

## Panel

![Dört örnek sitenin bulunduğu panel](../images/dashboard-tr.png)

*Örnek veri.* Her sitenin bir kartı vardır:

- **A–F notu:** güvenlik kontrollerinin özeti, günde bir kez hesaplanır. Açıkta kalmış bir dosya gibi kritik bir bulgu notu doğrudan F yapar.
- **Durum:** çalışıyor, çöktü, bakımda, duraklatıldı ya da bilinmiyor.
- **Kırmızı etiketler:** senin bakmanı bekleyen bir şey var.

Sitenin adına tıklayınca geçmişi açılır:

![Yanıt süresi grafiği, 30 günlük çalışma çubukları ve olaylar](../images/site-detail-tr.png)

## Neleri izler?

```mermaid
flowchart TB
    S[[Sentinel]] --> E[Çalışıyor mu?]
    S --> G[Güvende mi?]
    S --> Y[Yakında sorun<br/>çıkar mı?]
    E --> E1[Site ve API'ler<br/>Yanıt süresi<br/>Portlar<br/>Yedek gibi görevler]
    G --> G1[Yeni ya da değişen script<br/>Açığı bilinen kütüphaneler<br/>DNS değişikliği<br/>Açıkta kalmış dosyalar<br/>SEO spam<br/>Sahte alan adları<br/>Kara listeler]
    Y --> Y1[SSL bitiş tarihi<br/>Alan adı bitiş tarihi<br/>Eski WordPress<br/>Aramadan gizlenme<br/>Kırık linkler]
```

## Yanlış alarmı nasıl önler?

```mermaid
sequenceDiagram
    participant S as Sentinel
    participant W as Site
    participant K as Sen
    S->>W: 12.00 kontrol
    W--xS: yanıt yok
    S->>W: 3 saniye sonra tekrar
    W--xS: yanıt yok (1. hata)
    Note over S: henüz uyarı yok
    S->>W: 12.05 kontrol ve tekrar
    W--xS: yanıt yok (2. hata)
    S->>K: Site çöktü
    Note over S: 30 dakika sonra, sonra 2 saatte bir
    S->>K: Hâlâ çökük
    W-->>S: üst üste 2 başarılı yanıt
    S->>K: Düzeldi, toplam kesinti süresiyle
```

İstersen kesinti, uyarı gönderilmeden önce başka ülkelerdeki noktalardan da doğrulanır.

## Kimler kullanır?

| Kim | Ne görür? | Nasıl girer? |
|---|---|---|
| **Yönetici** | her şeyi; ekler, değiştirir, siler | Cloudflare Access girişi |
| **İzleyici** (ekip üyesi) | her şeyi, ama değiştiremez | Cloudflare Access girişi |
| **Müşteri** | yalnızca kendi sitelerini, senin izin verdiğin kadar | `/status` sayfasında, e-postasına gelen kodla |
| **Ziyaretçi** (isteğe bağlı) | yalnızca herkese açtığın sitelerin çalışma durumunu | `/durum` sayfasında, giriş yapmadan |

Müşterinin gördüğü sayfa:

![Müşteri durum sayfası](../images/status-page-tr.png)

## Parçaları

```mermaid
flowchart LR
    sen([Sen]) --> giris[Cloudflare Access<br/>giriş] --> panel[Panel]
    musteri([Müşteri]) --> giris2[Ayrı giriş] --> durum[Durum sayfası]
    ziyaretci([Ziyaretçi]) --> acik[Herkese açık sayfa]
    gorev([Yedek görevi]) --> hb[Heartbeat adresi]
    panel --> db[(Veritabanı)]
    durum --> db
    acik --> db
    hb --> db
    isci[Cron Worker<br/>her dakika uyanır] <--> db
    isci -- kontrol eder --> site([Siteler])
    isci -- uyarır --> kanal([Telegram, e-posta,<br/>Slack, telefon…])
```

Hepsi senin Cloudflare hesabında, ücretsiz planın sınırları içinde çalışacak şekilde tasarlandı. Arada başka bir şirket ya da sunucu yoktur. Parolalar ve anahtarlar veritabanına yazılmaz, panelde gösterilmez.

## Kurulum, kısaca

1. Depoyu fork'la.
2. **Settings → Secrets and variables → Actions** bölümüne `CLOUDFLARE_API_TOKEN` ve `CLOUDFLARE_ACCOUNT_ID` ekle.
3. **Actions → Deploy → Run workflow** ile çalıştır.
4. Paneli Cloudflare Access ile koru. **Bu adım zorunludur;** yapılana kadar panel hiçbir isteğe yanıt vermez.
5. Bir uyarı kanalı ekle, **Test gönder**'e bas, ilk siteni ekle.

Adımların tamamı: [Deployment](../deployment.md).

## Bilmen gereken sınırlar

- Sunucunun içindeki dosyaları göremez; virüs temizlemez.
- Sorunu düzeltmez, haber verir.
- Google Safe Browsing yalnızca ticari olmayan kullanım için ücretsizdir; bu yüzden kapalı gelir.
- **Yalnızca sahibi olduğun ya da yazılı izin aldığın sitelerde kullan.** Başkasının sitesini taramak yasa dışı olabilir.

## Sözlük

| Terim | Anlamı |
|---|---|
| **Heartbeat** | zamanlanmış bir görevin "ben çalıştım" sinyali |
| **Cron Worker** | her dakika uyanıp kontrolleri yapan program |
| **Uptime** | sitenin çalışır olduğu sürenin oranı |
| **DNS** | alan adını sunucu adresine bağlayan kayıtlar |
| **Bulgu** | düzeltilene kadar açık kalan bir güvenlik sorunu |
| **Bakım modu** | sitenin kontrol edildiği ama uyarı gönderilmeyen zaman |

## Ayrıntılı belgeler

| Belge | Ne anlatır? |
|---|---|
| [User guide](../user-guide.md) | paneli adım adım kullanma |
| [Monitoring and alerts](../monitoring.md) | neyin kontrol edildiği, ne zaman uyarı geldiği |
| [Security checks](../security-checks.md) | her güvenlik kontrolünün nasıl çalıştığı |
| [Integrations](../integrations.md) | Search Console, Brevo ve diğer servisler |
| [Deployment](../deployment.md) · [Configuration](../configuration.md) | kurulum, sırlar ve ayarlar |
| [Operations](../operations.md) | sorun giderme, güncelleme, yedekleme |
| [Requirements](../requirements.md) · [Roadmap](../roadmap.md) | gereksinimler ve yol haritası |
| [Architecture](../architecture.md) · [Data model](../data-model.md) · [API](../api.md) | kodun yapısı, veritabanı, uç noktalar |
| [Security design](../security.md) · [Decisions](../decisions/README.md) | tehditler, önlemler ve tasarım kararları |
| [Testing](../testing.md) · [Design system](../design-system.md) · [Contributing](../../CONTRIBUTING.md) | test, tasarım dili, katkı verme |

**Lisans:** AGPL-3.0. Değiştirilmiş bir sürümü ağ üzerinden hizmet olarak sunarsan kaynak kodunu kullanıcılarına açman gerekir.
