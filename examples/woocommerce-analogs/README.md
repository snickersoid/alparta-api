# WooCommerce analogs plugin

1. Copy `alparta-analogs.php` to `wp-content/plugins/alparta-analogs/` and activate it.
2. Add `define('ALPARTA_API_KEY', 'ak_live_XXXX');` to `wp-config.php`.
3. Products with a SKU and a brand attribute (`pa_brand` by default) get an "Analogs" block under the summary. Or use the shortcode `[alparta_analogs sku="0986452044" brand="BOSCH"]`.

Results are cached for 6 hours (WordPress transients), so each product costs one quota unit per 6 hours.
