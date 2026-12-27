<?php // wp eval-file publish.php <katalog> <draft|publish>  — tworzy/aktualizuje pomoc IonScrape (PL i EN)
[$dir, $status] = $args;
require_once ABSPATH . 'wp-admin/includes/image.php';
require_once ABSPATH . 'wp-admin/includes/file.php';
require_once ABSPATH . 'wp-admin/includes/media.php';
$pages = [
  'pl' => [5034, 'IonScrape — pomoc: funkcje wtyczki krok po kroku', 'IonScrape — pomoc i instrukcja: scraper danych bez kodowania', 'Instrukcja wtyczki IonScrape ze zrzutami: wykrywanie list, kolumny, paginacja, eksport CSV i XLSX, e-maile i tabele — jak użyć, uprawnienia i ograniczenia.'],
  'en' => [5035, 'IonScrape help: every feature step by step', 'IonScrape help and user guide: no-code web scraper', 'IonScrape user guide with screenshots: list detection, columns, pagination, CSV and XLSX export, emails and tables, permissions and limitations.'],
];
$ids = [];
foreach ($pages as $lang => [$parent, $title, $seo, $desc]) {
  $html = file_get_contents("$dir/$lang.html");
  $html = preg_replace_callback('/\{\{IMG:([a-z0-9-]+)\}\}/', function ($m) use ($dir) {
    $name = "ionscrape-help-{$m[1]}";
    $old = get_posts(['post_type' => 'attachment', 'name' => $name, 'post_status' => 'inherit', 'numberposts' => 1, 'lang' => '']);
    if ($old) return wp_get_attachment_url($old[0]->ID);
    $tmp = wp_tempnam($name); copy("$dir/img/$name.webp", $tmp);
    $id = media_handle_sideload(['name' => "$name.webp", 'tmp_name' => $tmp], 0);
    if (is_wp_error($id)) { WP_CLI::error($id->get_error_message()); }
    return wp_get_attachment_url($id);
  }, $html);
  $found = get_posts(['post_type' => 'page', 'name' => 'help', 'post_parent' => $parent, 'post_status' => 'any', 'numberposts' => 1, 'lang' => '']);
  $post = ['post_type' => 'page', 'post_title' => $title, 'post_name' => 'help', 'post_parent' => $parent, 'post_status' => $status, 'post_content' => $html, 'post_author' => 1];
  if ($found) $post['ID'] = $found[0]->ID;
  kses_remove_filters(); // style i iframe
  $id = $found ? wp_update_post(wp_slash($post), true) : wp_insert_post(wp_slash($post), true);
  if (is_wp_error($id)) WP_CLI::error($id->get_error_message());
  update_post_meta($id, '_wp_page_template', 'ion301-offer-page.php');
  update_post_meta($id, '_yoast_wpseo_title', $seo);
  update_post_meta($id, '_yoast_wpseo_metadesc', $desc);
  pll_set_post_language($id, $lang);
  $ids[$lang] = $id;
}
pll_save_post_translations($ids);
foreach ($ids as $l => $id) echo "$l $id " . get_post_status($id) . ' ' . get_permalink($id) . ($status === 'draft' ? ' preview: ' . get_preview_post_link($id) : '') . "\n";
