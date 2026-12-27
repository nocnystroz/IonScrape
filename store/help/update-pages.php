<?php // wp eval-file update-pages.php <katalog> — aktualizuje 5034/5035 (z kontrolą, że treść nie zmieniła się od kopii)
[$dir] = $args;
$meta = [
  'pl' => [5034, 'Bezpłatna wtyczka Chrome do scrapowania danych bez kodowania: listy, paginacja, e-maile i tabele, eksport CSV i XLSX. Działa lokalnie.'],
  'en' => [5035, 'Free no-code Chrome web scraper: lists, pagination, emails and tables, export to CSV and XLSX. Runs locally in your browser.'],
];
foreach ($meta as $lang => [$id, $desc]) {
  if (rtrim(get_post($id)->post_content) !== rtrim(file_get_contents("$dir/before-$id.html"))) WP_CLI::error("$id: treść zmieniona od kopii");
  $html = preg_replace_callback('/\{\{IMG:([a-z0-9-]+)\}\}/', function ($m) {
    $a = get_posts(['post_type' => 'attachment', 'name' => "ionscrape-help-{$m[1]}", 'post_status' => 'inherit', 'numberposts' => 1, 'lang' => '']);
    if (!$a) WP_CLI::error("brak obrazu {$m[1]}");
    return wp_get_attachment_url($a[0]->ID);
  }, file_get_contents("$dir/page-$lang.html"));
  kses_remove_filters();
  $r = wp_update_post(wp_slash(['ID' => $id, 'post_content' => $html]), true);
  if (is_wp_error($r)) WP_CLI::error($r->get_error_message());
  update_post_meta($id, '_yoast_wpseo_metadesc', $desc);
  echo "$id " . get_permalink($id) . "\n";
}
