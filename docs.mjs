// OpenAPI 3.1 и страница документации. Тарифы берутся из tariffs.yaml (объект T).
const R = (desc, ex) => ({ description: desc, content: { 'application/json': { example: ex } } });
const Q = (name, desc, req = false, schema = { type: 'string' }) => ({ name, in: 'query', required: req, description: desc, schema });
const P = (name, desc) => ({ name, in: 'path', required: true, description: desc, schema: { type: 'string' } });
const ERR = { 401: R('Нет или неверный ключ', { ok: false, error: { code: 'key_invalid', message: 'Ключ не найден или отозван' } }), 429: R('Превышен rps или квота (заголовки X-RateLimit-*, Retry-After)', { ok: false, error: { code: 'quota_exceeded', message: '...' } }) };

export function openapi(T, BASE) {
  const sec = [{ bearer: [] }];
  const g = (summary, parameters, ok, extra = {}) => ({ get: { summary, parameters, security: sec, responses: { 200: R('Успех', ok), ...ERR, ...extra } } });
  return {
    openapi: '3.1.0',
    info: { title: 'ALPARTA Data API', version: '1.0.0', description: 'Данные об автозапчастях: поиск по номеру, кроссы и OE-номера, бренды, марки и модели, расшифровка VIN. Источник всех данных: ALPARTA. Один ключ работает и для REST, и для MCP (общая квота). Единица квоты: обычный запрос = 1. VIN тарифицируется отдельно, вне квоты.' },
    servers: [{ url: BASE + '/v1' }],
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer', description: 'Authorization: Bearer $API_KEY' } } },
    paths: {
      '/search': g('Поиск по артикулу/номеру', [Q('q', 'Номер (W712/75, 0986452044)', true), Q('brand', 'Бренд для уточнения'), Q('limit', 'до 50', false, { type: 'integer' })], { ok: true, data: { q: 'W71275', total: 3, results: [{ brand: 'MANN-FILTER', number: 'W 712/75', name: 'Масляный фильтр', match: 'exact', href: '/v1/parts/MANN-FILTER/W%20712%2F75' }] }, meta: { source: 'ALPARTA', units: 1, cost_rub: 0, ms: 40 } }),
      '/parts/{brand}/{number}': g('Карточка номера', [P('brand', 'Бренд'), P('number', 'Номер')], { ok: true, data: { brand: 'MANN-FILTER', number: 'W 712/75', name: 'Масляный фильтр', oe_numbers: [{ brand: 'CHEVROLET', number: '96565412' }], counts: { oe: 8, crosses: 87 } } }, { 404: R('Не найдено', { ok: false, error: { code: 'not_found' } }) }),
      '/parts/{brand}/{number}/crosses': g('Кроссы и OE-номера (аналоги)', [P('brand', 'Бренд'), P('number', 'Номер'), Q('kind', 'oe | iam | all'), Q('limit', 'до 500', false, { type: 'integer' })], { ok: true, data: { total: 87, crosses: [{ kind: 'iam', brand: 'BOSCH', number: 'F 026 407 022', name: null }] } }),
      '/parts/{brand}/{number}/applicability': g('Applicability: vehicles the part fits (facts only, with confidence)', [P('brand', 'Brand'), P('number', 'Part number'), Q('vin', 'VIN: keep only entries that fit the resolved vehicle'), Q('make', 'Vehicle make filter'), Q('model', 'Vehicle model filter'), Q('year', 'Production year', false, { type: 'integer' }), Q('limit', 'up to 500', false, { type: 'integer' }), Q('offset', '', false, { type: 'integer' })], { ok: true, data: { brand: 'MANN-FILTER', number: 'W 712/75', total: 1, fitment: [{ make: 'Volkswagen', model: 'Golf V', year_from: 2003, year_to: 2008, engine: '1.9 TDI', confidence: 0.92 }] }, meta: { source: 'ALPARTA', units: 1, cost_rub: 0, ms: 25 } }, { 501: R('Switched off (feature_disabled)', { ok: false, error: { code: 'feature_disabled' } }) }),
      '/parts/{brand}/{number}/offers': g('Цены и наличие (3 единицы квоты)', [P('brand', 'Бренд'), P('number', 'Номер')], {}, { 501: R('Пока недоступно (feature_disabled)', { ok: false, error: { code: 'feature_disabled' } }) }),
      '/brands': g('Бренды запчастей и семейства', [Q('q', 'фильтр по названию'), Q('limit', 'до 500', false, { type: 'integer' }), Q('offset', '', false, { type: 'integer' })], { ok: true, data: { total: 28908, brands: [{ brand: 'MANN-FILTER', family: 'MANN-FILTER' }] } }),
      '/vehicles': g('Марки транспорта', [Q('type', 'PC легковые, CV грузовые, MC мото, ENG, AXLE'), Q('q', 'фильтр')], { ok: true, data: { type: 'PC', makes: [{ make: 'VW', title: 'Volkswagen', models: 483, popular: true }] } }),
      '/vehicles/{make}/models': g('Модели марки', [P('make', 'Код марки из /vehicles'), Q('type', 'PC|CV|MC'), Q('year', 'год выпуска'), Q('q', 'фильтр')], { ok: true, data: { make: 'VW', models: [{ model: 'GOLF V (1K1)', years_from: 2003, years_to: 2008 }] } }),
      '/catalogs': g('Покрытие данных по маркам и рынкам', [], { ok: true, data: { coverage: [{ brand: 'DAIHATSU', market: 'JP', sources: 2 }] } }),
      '/vin/{vin}': g('Расшифровка VIN (платно: вне квоты, списывается VIN-кредит или баланс)', [P('vin', '17 знаков или номер кузова')], { ok: true, data: { vin: 'WVWZZZ1KZ6W612345', decoded: { wmi: 'WVW', make: 'VW', year: 2006 }, resolved: { make: 'VW', model: 'GOLF V (1K1)', year: 2006, confidence: 'high' } }, meta: { source: 'ALPARTA', units: 0, cost_rub: 15, ms: 900 } }, { 402: R('Недостаточно средств: пополните баланс или купите пакет VIN', { ok: false, error: { code: 'payment_required', price_rub: 15, balance_rub: 0 } }) }),
      '/usage': g('Остаток квоты, баланс, история за 30 дней', [], { ok: true, data: { plan: 'free', quota: 50, used: 3, remaining: 47, balance_rub: 0 } }),
      '/tariffs': { get: { summary: 'Публичная сетка тарифов (без ключа)', responses: { 200: R('Тарифы', { ok: true }) } } },
    },
  };
}

export function docsHtml(T, BASE) {
  const o = openapi(T, BASE);
  const rows = Object.entries(o.paths).map(([p, v]) => { const m = v.get; return `<section id="${p.replace(/\W+/g, '_')}"><h3><span class=m>GET</span> /v1${p}</h3><p>${m.summary}</p>${(m.parameters || []).length ? '<table>' + m.parameters.map(x => `<tr><td><code>${x.name}</code></td><td>${x.in === 'path' ? 'путь' : 'query'}${x.required ? ', обяз.' : ''}</td><td>${x.description}</td></tr>`).join('') + '</table>' : ''}<pre>${esc(JSON.stringify((m.responses[200].content || {})['application/json']?.example ?? {}, null, 2))}</pre></section>`; }).join('');
  const tr = Object.entries(T.plans).map(([id, p]) => p.contact ? `<tr><td>${p.title}</td><td>от ${p.from_rub.toLocaleString('ru')} ₽</td><td colspan=4>по запросу, договор, белые IP</td></tr>` : `<tr><td>${p.title}</td><td>${p.price_rub ? p.price_rub.toLocaleString('ru') + ' ₽ / мес' : '0'}</td><td>${p.quota.toLocaleString('ru')} / ${p.quota_period === 'day' ? 'сутки' : 'мес'}</td><td>${p.rps}</td><td>${p.overage_rub != null ? p.overage_rub + ' ₽' : 'нет (429)'}</td><td>${p.vin_price_rub} ₽</td></tr>`).join('');
  return `<!doctype html><html lang=ru><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>ALPARTA Data API: документация</title><style>
body{font:15px/1.55 system-ui,Segoe UI,Arial;margin:0;background:#0f1419;color:#e6e9ee}main{max-width:900px;margin:0 auto;padding:28px 18px 80px}h1{font-size:28px}h2{margin-top:38px;border-bottom:1px solid #2a323d;padding-bottom:6px}a{color:#7cc4ff}code,pre{background:#1a212b;border-radius:6px;font:13px ui-monospace,Consolas,monospace}code{padding:1px 5px}pre{padding:12px;overflow:auto}table{border-collapse:collapse;width:100%;margin:8px 0}td,th{border:1px solid #2a323d;padding:6px 9px;text-align:left;vertical-align:top}th{background:#1a212b}.m{background:#1c7c54;color:#fff;border-radius:4px;padding:1px 7px;font-size:12px;margin-right:6px}section{margin:20px 0}nav a{margin-right:14px}</style><main>
<h1>ALPARTA Data API</h1><nav><a href="#start">Быстрый старт</a><a href="#tariffs">Тарифы</a><a href="#endpoints">Эндпоинты</a><a href="#errors">Ошибки</a><a href="/openapi.json">OpenAPI 3.1</a><a href="/cabinet">Кабинет</a></nav>
<p>Данные об автозапчастях: поиск по номеру, кроссы и OE-номера, бренды, марки и модели, расшифровка VIN. Источник всех данных: ALPARTA. Один ключ работает для REST и для MCP-сервера, квота общая.</p>
<h2 id=start>Быстрый старт</h2><p>1. Зарегистрируйтесь в <a href="/cabinet">кабинете</a> по e-mail (код на почту), получите ключ. 2. Отправьте запрос:</p>
<pre>curl -H "Authorization: Bearer $API_KEY" "${BASE}/v1/search?q=W71275"</pre>
<p>Ответ: <code>{"ok":true,"data":{...},"meta":{"source":"ALPARTA","units":1,"cost_rub":0,"ms":40}}</code>. Заголовки <code>X-RateLimit-Limit</code>, <code>X-RateLimit-Remaining</code>, <code>X-RateLimit-Plan</code> показывают квоту; <code>Retry-After</code> при 429.</p>
<h2 id=tariffs>Тарифы</h2><table><tr><th>Тариф<th>Цена<th>Квота<th>rps<th>Сверх квоты<th>VIN</tr>${tr}</table>
<p>Обычный запрос = 1 единица квоты. VIN всегда платный и вне квоты: поштучно с баланса или из пакетов (${T.vin.packs.map(p => p.n + ' шт. за ' + p.rub.toLocaleString('ru') + ' ₽').join(', ')}). Годовая оплата: скидка ${T.annual_discount * 100}%. Сверх квоты на платных тарифах запросы списываются с баланса, при пустом балансе возвращается 429.</p>
<h2 id=endpoints>Эндпоинты</h2>${rows}
<h2 id=errors>Ошибки</h2><p>Формат: <code>{"ok":false,"error":{"code":"...","message":"..."}}</code>. Коды HTTP: 400 неверный запрос, 401 нет/неверный ключ, 402 нет средств для VIN, 403 аккаунт заблокирован, 404 не найдено, 429 лимит rps или квоты, 501 эндпоинт пока выключен, 502 источник недоступен.</p>
<p style="margin-top:40px;color:#8a95a3">Данные предоставляются «как есть». Использование регулируется <a href="https://alparta.ru/api/oferta/">офертой</a> (<a href="https://alparta.ru/api/terms/">Terms of Service, EN</a>) и <a href="https://alparta.ru/api/privacy/">политикой обработки персональных данных</a>.</p></main></html>`;
}
const esc = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
