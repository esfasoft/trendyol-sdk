# @esfasoft/trendyol

Typed TypeScript client for the **Trendyol Seller (Partner) API**, and the first client for **Trendyol's Seller MCP server**: use Trendyol with **Claude** (Claude Code, claude.ai, Claude API).
Trendyol Satıcı (Partner) API için tipli TypeScript istemcisi ve **Trendyol MCP**'yi **Claude** ile kullanmak için hazır araçlar.

[Türkçe](#türkçe) · [English](#english) · [Trendyol MCP + Claude](#trendyol-mcpyi-claude-ile-kullanma) · [Trendyol MCP with Claude](#using-trendyol-mcp-with-claude)

> **Status:** early (`0.x`), on npm as `@esfasoft/trendyol`. The core client (auth, rate limits, retries, errors) is ready; endpoint helpers are being added group by group. You can already call any endpoint with `client.request`.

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

### Siparişler

```ts
// Tek sayfa (en çok 200). Tarih aralığı istek başına en çok 14 gün.
const sayfa = await trendyol.orders.list({ status: 'Created', startDate: dun, endDate: new Date() });

// Uzun aralık: 14 günlük pencerelere böler, sayfa sayfa gezer
for await (const paket of trendyol.orders.iterate({ startDate: ucAyOnce })) { /* ... */ }

// Son eşitlemeden beri değişenler (cursor ile)
for await (const paket of trendyol.orders.iterateStream({ lastModifiedStartDate: sonEsitleme })) { /* ... */ }

const paketler = await trendyol.orders.getByOrderNumber('10123456789'); // siparişin TÜM paketleri
await trendyol.orders.markPicking(paket.id, paket.lines!.map((l) => ({ lineId: l.id, quantity: l.quantity })));
await trendyol.orders.markInvoiced(paket.id, satirlar, 'FTR2026000001');
await trendyol.orders.updateTrackingNumber(paket.id, 'TAKIPNO');   // yalnız Picking/Invoiced iken
await trendyol.orders.changeCargoProvider(paket.id, 'YKMP');       // Created dahil açık her durumda
await trendyol.orders.sendInvoiceLink({ packageId: paket.id, invoiceLink: 'https://...' });
```

Trendyol'un belgelemediği tuzaklar:

- `orderDate` Türkiye saatini UTC gibi gönderir (3 saat ileri). Gerçek an için `parseTrendyolOrderDate(paket.orderDate)`. `packageHistories[].createdDate` gerçek UTC'dir.
- `Awaiting` paketlerde takip numarası `0`, kargo firması `***` gelir. `trendyolTrackingNumber()` / `trendyolCargoProviderName()` bunları `null` yapar; maskeyi kaydederseniz gerçek değeri ezersiniz.
- Takip numarası sayı olarak gelir; büyük değerler için string'e çevirin (`trendyolTrackingNumber` çevirir).
- Bir sipariş birden çok pakete bölünebilir: paketi sıradan değil `id` ile seçin.

### Trendyol MCP'yi Claude ile kullanma

Trendyol, Satıcı Paneli için bir **MCP sunucusu** (Model Context Protocol) açtı: satış, ürün, kampanya, komisyon, yorum, kargo ve mağaza performansı verilerini yapay zekâ asistanlarına açan 80'den fazla araç (yazarken 82). Satıcı kendi Trendyol hesabıyla giriş yapar (OAuth); API anahtarı gerekmez. Bu paket o sunucuyu **Claude** ile (Claude Code, claude.ai, Claude API) ve kendi kodunuzdan kullanmanızı sağlar.

**Claude Code** (terminalde, en kısa yol):

```bash
claude mcp add --transport http trendyol https://seller-mcp-federation-gw.trendyol.com/mcp
```

Ardından Claude Code'da `/mcp` yazın, `trendyol` sunucusunu seçip **Authenticate** deyin, tarayıcıda Trendyol satıcı hesabınızla giriş yapın. Sonra doğrudan sorun: "Geçen hafta en çok satan 10 ürünüm hangisi?", "Komisyonu düşen kampanyalara hangi ürünlerim girebilir?". İlk giriş bazen hata verir, tekrar deneyince geçer.

**claude.ai:** Ayarlar › Bağlayıcılar › Özel bağlayıcı ekle, adres olarak `https://seller-mcp-federation-gw.trendyol.com/mcp` girin ve Trendyol ile bağlanın.

**Claude API** (kendi uygulamanızda Claude'a Trendyol verisini sordurun):

```ts
import Anthropic from '@anthropic-ai/sdk';
import { CLAUDE_MCP_CLIENT_BETA, trendyolMcpForClaude } from '@esfasoft/trendyol/mcp';

const claude = new Anthropic();
const msg = await claude.beta.messages.create({
  model: 'claude-opus-5-5',
  max_tokens: 4096,
  betas: [CLAUDE_MCP_CLIENT_BETA],
  ...trendyolMcpForClaude({ accessToken }), // mcp_servers + tools (yalnız okuma araçları)
  messages: [{ role: 'user', content: 'Son 30 günde iade oranı en yüksek 5 ürünüm ve nedenleri?' }],
});
```

**Kod ile, yapay zekâ olmadan** (raporlama, gece işleri):

```ts
import { TrendyolMcpClient } from '@esfasoft/trendyol/mcp';

const mcp = new TrendyolMcpClient({ accessToken });
const araclar = await mcp.listTools();
const oturum = await mcp.callTool('getSessionInfo');
```

**Giriş (token alma):** `npx -p @esfasoft/trendyol trendyol-mcp login` tarayıcıda Trendyol girişini açar, token'ı `~/.config/trendyol-mcp/token.json` dosyasına (izin 600) yazar. Sunucuda tarayıcı yoksa `--paste`: girişten sonra açılan `127.0.0.1` adresini kopyalayıp yapıştırırsınız. Kendi uygulamanızda aynı akış: `createTrendyolMcpAuthorization()` ile adres, `completeTrendyolMcpAuthorization()` ile token. Diğer komutlar: `status`, `tools`, `call <araç> '{...}'`, `claude-code`.

Bilinmesi gerekenler (Trendyol bunları belgelemiyor, ölçtük):

- Token yaklaşık **7 gün** geçerli, **yenileme (refresh) yok**: süre dolunca satıcı tekrar giriş yapar. `trendyolMcpTokenExpiresSoon()` son 24 saati bildirir.
- Kendi istemcinizde yönlendirme adresi yalnız `http://127.0.0.1:<port>/callback` (veya `localhost`) olabilir.
- **Yazan 4 araç** var: `updateSellerProductPrice`, `updateSellerProductStock`, `updateSellerProductArchiveStatus`, `createBrand`. Paket bunları varsayılan olarak **kapalı** tutar (`allowWriteTools: true` ile açılır). Fiyat ve stok değişikliği geri alınamaz; toplu iş için stok-fiyat servisi (`client.inventory`) daha uygundur.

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

Typed helpers, one group at a time: ~~catalog (categories, attributes, brands)~~ (done) → ~~products~~ (done) → ~~price & inventory~~ (done) → ~~orders / shipment packages~~ (done) → ~~Trendyol MCP + Claude~~ (done) → claims → questions → webhooks → finance.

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

### Orders

```ts
const page = await trendyol.orders.list({ status: 'Created', startDate, endDate }); // max 200, max 14-day range
for await (const pkg of trendyol.orders.iterate({ startDate: threeMonthsAgo })) {}  // splits into 14-day windows
for await (const pkg of trendyol.orders.iterateStream({ lastModifiedStartDate })) {} // cursor, changes since last sync

const packages = await trendyol.orders.getByOrderNumber('10123456789');            // every package of the order
await trendyol.orders.markPicking(pkg.id, pkg.lines!.map((l) => ({ lineId: l.id, quantity: l.quantity })));
await trendyol.orders.markInvoiced(pkg.id, lines, 'INV2026000001');
await trendyol.orders.updateTrackingNumber(pkg.id, 'TRACKING');   // only while Picking / Invoiced
await trendyol.orders.changeCargoProvider(pkg.id, 'YKMP');        // any open status, Created included
await trendyol.orders.sendInvoiceLink({ packageId: pkg.id, invoiceLink: 'https://...' });
```

Undocumented quirks:

- `orderDate` is Turkey local time sent as if it were UTC (3 hours ahead). Use `parseTrendyolOrderDate()`. `packageHistories[].createdDate` is real UTC.
- `Awaiting` packages mask the tracking number as `0` and the carrier as `***`. `trendyolTrackingNumber()` / `trendyolCargoProviderName()` return `null` for them; storing the mask overwrites the real value later.
- One order can be split into several packages: pick a package by `id`, never by position.

### Using Trendyol MCP with Claude

Trendyol runs an **MCP server** (Model Context Protocol) for Seller Center: 80+ tools (82 at the time of writing) that expose sales, products, campaigns, commissions, reviews, shipments and store performance to AI assistants. The seller signs in with their own Trendyol account (OAuth); no API key needed. This package lets you use it with **Claude** (Claude Code, claude.ai, the Claude API) and from your own code.

**Claude Code:**

```bash
claude mcp add --transport http trendyol https://seller-mcp-federation-gw.trendyol.com/mcp
```

Then run `/mcp` in Claude Code, pick `trendyol`, choose **Authenticate** and sign in with your Trendyol seller account. Ask away: "Which 10 products sold most last week?". The first sign-in sometimes fails; retry.

**claude.ai:** Settings › Connectors › Add custom connector, URL `https://seller-mcp-federation-gw.trendyol.com/mcp`, connect with Trendyol.

**Claude API:**

```ts
import Anthropic from '@anthropic-ai/sdk';
import { CLAUDE_MCP_CLIENT_BETA, trendyolMcpForClaude } from '@esfasoft/trendyol/mcp';

const claude = new Anthropic();
const msg = await claude.beta.messages.create({
  model: 'claude-opus-5-5',
  max_tokens: 4096,
  betas: [CLAUDE_MCP_CLIENT_BETA],
  ...trendyolMcpForClaude({ accessToken }), // mcp_servers + tools (read-only allowlist)
  messages: [{ role: 'user', content: 'Which 5 products had the highest return rate in the last 30 days, and why?' }],
});
```

**Plain code, no LLM:**

```ts
import { TrendyolMcpClient } from '@esfasoft/trendyol/mcp';

const mcp = new TrendyolMcpClient({ accessToken });
const tools = await mcp.listTools();
const session = await mcp.callTool('getSessionInfo');
```

**Getting a token:** `npx -p @esfasoft/trendyol trendyol-mcp login` opens the Trendyol sign-in and stores the token in `~/.config/trendyol-mcp/token.json` (mode 600). On a headless server use `--paste` and paste the `127.0.0.1` address the browser lands on. In your own app: `createTrendyolMcpAuthorization()` for the URL, `completeTrendyolMcpAuthorization()` for the token (OAuth 2.1, dynamic client registration, PKCE S256). Other commands: `status`, `tools`, `call <tool> '{...}'`, `claude-code`.

Good to know (not documented by Trendyol, measured):

- Tokens last about **7 days** and there is **no refresh token**; the seller signs in again. `trendyolMcpTokenExpiresSoon()` flags the last 24 hours.
- For your own client the redirect URI must be `http://127.0.0.1:<port>/callback` (or `localhost`).
- **4 write tools**: `updateSellerProductPrice`, `updateSellerProductStock`, `updateSellerProductArchiveStatus`, `createBrand`. They are **off by default** here (`allowWriteTools: true` turns them on). Price and stock changes cannot be undone; for bulk work prefer the price & inventory endpoint (`client.inventory`).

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
