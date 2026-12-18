<?php
/**
 * Plugin Name: ALPARTA Analogs for WooCommerce
 * Description: Shows cross-references (analogs) from the ALPARTA Data API on the product page, looked up by SKU.
 * Version: 0.1.0
 * License: Apache-2.0
 *
 * Setup: add to wp-config.php
 *   define('ALPARTA_API_KEY', 'ak_live_XXXX');
 *   define('ALPARTA_BRAND_ATTRIBUTE', 'pa_brand'); // optional: product attribute that holds the brand
 * Shortcode: [alparta_analogs sku="0986452044" brand="BOSCH"]
 */
if (!defined('ABSPATH')) { exit; }

function alparta_fetch_crosses($brand, $number) {
    if (!defined('ALPARTA_API_KEY')) { return array(); }
    $key = 'alparta_x_' . md5($brand . '|' . $number);
    $cached = get_transient($key);
    if ($cached !== false) { return $cached; }

    $url = 'https://api.alparta.com/v1/parts/' . rawurlencode($brand) . '/' . rawurlencode($number) . '/crosses?kind=all&limit=12';
    $res = wp_remote_get($url, array('timeout' => 10, 'headers' => array('Authorization' => 'Bearer ' . ALPARTA_API_KEY)));
    if (is_wp_error($res) || wp_remote_retrieve_response_code($res) !== 200) { return array(); }
    $body = json_decode(wp_remote_retrieve_body($res), true);
    $items = isset($body['data']['crosses']) ? $body['data']['crosses'] : array();
    set_transient($key, $items, 6 * HOUR_IN_SECONDS); // keep quota usage low
    return $items;
}

function alparta_analogs_html($brand, $number) {
    $items = alparta_fetch_crosses($brand, $number);
    if (!$items) { return ''; }
    $out = '<div class="alparta-analogs"><h3>Analogs</h3><ul>';
    foreach ($items as $c) {
        $out .= '<li>' . esc_html($c['brand'] . ' ' . $c['number']) . '</li>';
    }
    return $out . '</ul><small>Data: ALPARTA</small></div>';
}

add_shortcode('alparta_analogs', function ($atts) {
    $a = shortcode_atts(array('sku' => '', 'brand' => ''), $atts);
    return alparta_analogs_html($a['brand'], $a['sku']);
});

add_action('woocommerce_after_single_product_summary', function () {
    global $product;
    if (!$product || !$product->get_sku()) { return; }
    $attr = defined('ALPARTA_BRAND_ATTRIBUTE') ? ALPARTA_BRAND_ATTRIBUTE : 'pa_brand';
    $brand = $product->get_attribute($attr);
    if (!$brand) { return; }
    echo alparta_analogs_html($brand, $product->get_sku());
}, 15);
