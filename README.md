# @esfasoft/trendyol

Typed TypeScript client for the **Trendyol Seller (Partner) API**.
Trendyol Satıcı (Partner) API için tipli TypeScript istemcisi.

[Türkçe](#türkçe) · [English](#english)

> **Status:** early (`0.x`). The core client (auth, rate limits, retries, errors) is ready; endpoint helpers are being added group by group. You can already call any endpoint with `client.request`.

---

## Türkçe

### Neden?

- **Ek bağımlılık yok:** Node'un kendi `fetch`'i ile çalışır.
- **Doğru kimlik doğrulama:** Basic auth ve Trendyol'un zorunlu tuttuğu `User-Agent` (`{satıcıId} - {entegrasyon adı}`) otomatik eklenir.
- **Rate limit hazır:** 14 Eylül 2026'dan beri geçerli **servis grubu limitleri** (ürün okuma, ürün yazma, stok-fiyat) ürün listeleme limiti seviyenize göre uygulanır. Fiyat güncellemede barkod başına dakikada 30 istek sınırı da gözetilir.
- **429 yönetimi:** `Retry-After` başlığına uyarak sınırlı sayıda yeniden dener.
- **Anlaşılır hatalar:** `TrendyolApiError` (durum kodu, gövde, Trendyol'un hata mesajı), `TrendyolRateLimitError`, `TrendyolTimeoutError`, `TrendyolNetworkError`.
- ESM ve CommonJS, tam TypeScript tipleri. Node 18.17+.

### Kurulum

```bash
npm install @esfasoft/trendyol
```

### Kullanım

```ts
import {
  TrendyolClient,
  TrendyolApiError,
  getTrendyolBatchFailures,
  getTrendyolBatchItemResults,
} from '@esfasoft/trendyol';

const trendyol = new TrendyolClient({
  apiKey: process.env.TRENDYOL_API_KEY!,
  apiSecret: process.env.TRENDYOL_API_SECRET!,
  sellerId: process.env.TRENDYOL_SELLER_ID!,
  integrationName: 'SelfIntegration', // satıcı panelindeki entegrasyon adı
  tier: '50000', // ürün listeleme limiti seviyeniz: 50000 | 75000 | 150000 | 500000 | unlimited
});

// Stok ve fiyat güncelleme (asenkron)
const { batchRequestId } = await trendyol.inventory.update([
  { barcode: 'ABC123', quantity: 10, salePrice: 199.9, listPrice: 249.9 },
]);

try {
  const sonuc = await trendyol.products.waitForBatchRequest(batchRequestId);
  for (const k of getTrendyolBatchItemResults(sonuc)) if (!k.ok) console.warn(k.barcode, k.reasons);
} catch (err) {
  if (err instanceof TrendyolApiError && err.isUserAgentError) {
    // 556: entegrasyon adı panelle birebir aynı olmalı
  }
}
```

Test ortamı için `baseUrl: TRENDYOL_STAGE_BASE_URL` verin.

### Katalog

```ts
// Kategori ağacı ve düz liste (yol + yaprak bilgisiyle)
const kategoriler = await trendyol.catalog.getCategories();
const yapraklar = kategoriler.filter((k) => k.leaf); // ürün yalnız yaprak kategoride açılır

// Kategori özellikleri (v2) ve tüm değerleri (sayfaları kendisi gezer)
const { categoryAttributes } = await trendyol.catalog.getCategoryAttributes(411);
const renkler = await trendyol.catalog.getAllAttributeValues(411, 47);

// Markalar
const sayfa = await trendyol.catalog.getBrands({ page: 0, size: 1000 });
const bulunan = await trendyol.catalog.searchBrandsByName('Acme');
```

### Rate limit

Varsayılan olarak aynı süreçteki tüm istemciler aynı sayacı paylaşır, böylece aynı satıcı için iki istemci limiti iki kez harcamaz. Belgelenen limitin %90'ı kullanılır (`safetyFactor`). Birden çok süreç çalıştırıyorsanız bu oranı düşürün. Kapatmak için `rateLimit: false`.

### Ürünler

```ts
// Ürün açma (asenkron): batchRequestId döner
const { batchRequestId } = await trendyol.products.create([
  {
    barcode: 'ABC-1', stockCode: 'ABC-1', productMainId: 'MODEL-1',
    title: 'Ürün adı', description: 'Açıklama', brandId: 7, categoryId: 411,
    quantity: 10, listPrice: 249.9, salePrice: 199.9, vatRate: 20, dimensionalWeight: 1,
    images: [{ url: 'https://ornek.com/1.jpg' }],
    attributes: [{ attributeId: 47, attributeValueId: 1 }],
  },
]);

// Sonucu bekle; parti COMPLETED olsa da tek tek kalemler FAILED olabilir
const sonuc = await trendyol.products.waitForBatchRequest(batchRequestId);
for (const hata of getTrendyolBatchFailures(sonuc)) console.warn(hata.barcode, hata.reasons);

// Güncelleme onay durumuna göre ayrılır
const durum = await trendyol.products.getByBarcode('ABC-1'); // yoksa null
if (!durum?.approved) await trendyol.products.updateUnapproved([{ barcode: 'ABC-1', title: 'Yeni ad' }]);
else {
  await trendyol.products.updateContent([{ contentId: durum.contentId!, title: 'Yeni ad' }]);
  await trendyol.products.updateVariants([{ barcode: 'ABC-1', vatRate: 10 }]);
}

// Arşiv (geri alınabilir) ve silme
await trendyol.products.setArchived([{ barcode: 'ABC-1', archived: true }]);
await trendyol.products.delete(['ABC-1']);

// Tüm onaylı ürünleri gez (sayfa ve nextPageToken kendiliğinden)
for await (const icerik of trendyol.products.iterateApproved()) {
  for (const v of icerik.variants ?? []) console.log(v.barcode, v.price?.salePrice);
}
```

Fiyat ve stok burada güncellenmez; onun için stok-fiyat servisi kullanılır.

### Stok ve fiyat

```ts
// Tek istek: en çok 1000 satır. Geçersiz satır varsa (barkodsuz, negatif stok,
// satış fiyatı > liste fiyatı) hiçbir şey gönderilmez.
await trendyol.inventory.update([{ barcode: 'ABC-1', quantity: 5 }]);

// Sınırsız sayıda satır: 1000'lik isteklere böler, her isteğin batchRequestId'sini döner
const isler = await trendyol.inventory.updateAll(satirlar);
```

Fiyat içeren satırlarda barkod başına dakikada 30 istek sınırı gönderimden önce beklenir. Trendyol bu sınır aşılınca isteği kabul ediyor ama o barkodu iş sonucunda hatalı yazıyor. İş sonucu birkaç saat sonra silinir.

### İletişim

Esfasoft Yazılım ve Teknoloji A.Ş. tarafından geliştirilir ve [Esenteg](https://esenteg.com.tr) içinde kullanılır.

- Hata ve istekler: [GitHub Issues](https://github.com/esfasoft/trendyol-sdk/issues)
- E-posta: [info@esfasoft.com.tr](mailto:info@esfasoft.com.tr)
- Web: [esfasoft.com.tr](https://www.esfasoft.com.tr) · [esenteg.com.tr](https://esenteg.com.tr)
- Güvenlik açığı: [SECURITY.md](SECURITY.md)

### Katkı

Katkılar açık! Bkz. [CONTRIBUTING.md](CONTRIBUTING.md). Başlamak için `good first issue` etiketli işlere bakın.

---

## English

### Why

- **Zero runtime dependencies:** uses Node's built-in `fetch`.
- **Correct auth:** Basic auth plus the `User-Agent` Trendyol requires (`{sellerId} - {integration name}`).
- **Rate limits built in:** the **service-group limits** in force since 14 September 2026 (product read, product write, inventory & price) are applied by your listing limit tier, plus the 30 requests/min per-barcode price limit.
- **429 handling:** bounded retries that honour `Retry-After`.
- **Clear errors:** `TrendyolApiError` (status, body, Trendyol's message), `TrendyolRateLimitError`, `TrendyolTimeoutError`, `TrendyolNetworkError`.
- ESM and CommonJS, full TypeScript types. Node 18.17+.

### Install

```bash
npm install @esfasoft/trendyol
```

### Usage

```ts
import { TrendyolClient } from '@esfasoft/trendyol';

const trendyol = new TrendyolClient({
  apiKey: process.env.TRENDYOL_API_KEY!,
  apiSecret: process.env.TRENDYOL_API_SECRET!,
  sellerId: process.env.TRENDYOL_SELLER_ID!,
  tier: '50000',
});

const brands = await trendyol.get('/integration/product/brands', { query: { page: 0, size: 100 } });
```

Use `baseUrl: TRENDYOL_STAGE_BASE_URL` for Trendyol's test environment.

### Catalog

```ts
const categories = await trendyol.catalog.getCategories(); // flat, with path + leaf flag
const tree = await trendyol.catalog.getCategoryTree();     // raw tree
const { categoryAttributes } = await trendyol.catalog.getCategoryAttributes(411); // v2, no values
const values = await trendyol.catalog.getAllAttributeValues(411, 47);            // all pages
const page = await trendyol.catalog.getAttributeValues(411, 47, { page: 0, size: 1000 });
const brands = await trendyol.catalog.getBrands({ page: 0, size: 1000 });
const found = await trendyol.catalog.searchBrandsByName('Acme');
```

`flattenTrendyolCategories(tree)` is exported too.

### Options

| Option | Default | |
|---|---|---|
| `integrationName` | `SelfIntegration` | Part of the `User-Agent`; must match the seller panel |
| `baseUrl` | `https://apigw.trendyol.com` | |
| `tier` | `50000` | Listing limit tier for product rate limits |
| `timeoutMs` | `30000` | Per request |
| `max429Retries` | `2` | |
| `rateLimit` | `{ safetyFactor: 0.9, maxWaitMs: 65000 }` | `false` disables it |
| `fetch` | global `fetch` | |
| `logger` | none | `{ warn, debug? }` |

### Roadmap

Typed helpers, one group at a time: ~~catalog (categories, attributes, brands)~~ (done) → ~~products~~ (done) → ~~price & inventory~~ (done) → orders / shipment packages → claims → questions → webhooks → finance.

### Products

```ts
const { batchRequestId } = await trendyol.products.create([item]);   // async, max 1000 items
const result = await trendyol.products.waitForBatchRequest(batchRequestId);
const failed = getTrendyolBatchFailures(result);                      // items can fail in a COMPLETED batch

const state = await trendyol.products.getByBarcode('ABC-1');          // null when not on Trendyol
await trendyol.products.updateUnapproved([...]);   // pending / rejected products, all fields
await trendyol.products.updateContent([...]);      // approved: title, description, images, attributes (by contentId)
await trendyol.products.updateVariants([...]);     // approved: per-barcode fields
await trendyol.products.updateDeliveryInfo([...]); // approved: delivery options, max 500
await trendyol.products.setArchived([{ barcode: 'ABC-1', archived: true }]);
await trendyol.products.delete(['ABC-1']);

const page = await trendyol.products.getApproved({ size: 100, barcode: 'ABC-1' }); // grouped by content
for await (const row of trendyol.products.iterateUnapproved()) { /* ... */ }
const buybox = await trendyol.products.getBuyboxInfo(['ABC-1']);   // max 10 barcodes
```

Iterators use offsets and then `nextPageToken`. If Trendyol stops at the 10 000 offset cap without a token, the iterator throws instead of silently returning a partial list; narrow the filter.

Price and stock are not updated here; use the price & inventory endpoint.

### Price & inventory

```ts
await trendyol.inventory.update([{ barcode: 'ABC-1', quantity: 5, salePrice: 99.9, listPrice: 120 }]); // max 1000
const refs = await trendyol.inventory.updateAll(rows); // any count, split into 1000s, one batch id per request
const result = await trendyol.products.waitForBatchRequest(refs[0]!.batchRequestId);
const perBarcode = getTrendyolBatchItemResults(result); // [{ barcode, ok, reasons }]
```

Items are validated before anything is sent (barcode, whole non-negative quantity, positive prices, `salePrice <= listPrice`). Priced items wait for the 30/min per-barcode limit first: past it, Trendyol accepts the request but fails that barcode in the batch. Batch results are deleted by Trendyol after a few hours.

### Contact

Built by Esfasoft Yazılım ve Teknoloji A.Ş. and used in production in [Esenteg](https://esenteg.com.tr).

- Bugs and requests: [GitHub Issues](https://github.com/esfasoft/trendyol-sdk/issues)
- Email: [info@esfasoft.com.tr](mailto:info@esfasoft.com.tr)
- Web: [esfasoft.com.tr](https://www.esfasoft.com.tr) · [esenteg.com.tr](https://esenteg.com.tr)

### Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: [SECURITY.md](SECURITY.md).

Not affiliated with or endorsed by Trendyol.

## License

MIT © Esfasoft A.Ş.
