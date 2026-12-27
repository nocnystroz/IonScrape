#!/usr/bin/env python3
"""Jednorazowy upload filmu promocyjnego. Poświadczenia: .env projektu newsy_selekcja (argument 1).
  python upload.py /ścieżka/newsy_selekcja   (pliki filmu, miniatury i napisów obok skryptu)
"""
import json, os, sys
import requests
from dotenv import dotenv_values

HERE = os.path.dirname(os.path.abspath(__file__))
DONE = os.path.join(HERE, 'result.json')
API, UP = 'https://www.googleapis.com/youtube/v3', 'https://www.googleapis.com/upload/youtube/v3'

TITLE_EN = 'IonScrape – No-Code Web Scraper for Chrome | Export to CSV, Excel, JSON'
TITLE_PL = 'IonScrape – web scraper do Chrome bez kodowania | Eksport CSV, Excel, JSON'
LINKS = 'https://github.com/nocnystroz/IonScrape\nhttps://ion301.com/'
DESC_EN = f"""🔎 Point, click and export data from websites – no code, no account, no cloud.

IonScrape is a Chrome extension that lives in the side panel. It detects repeating items (products, listings, search results), suggests columns and gives you a clean table.

⚡ WHAT YOU CAN DO
🎯 Detect lists automatically, or pick elements yourself
💡 Get suggested columns: title, price, link, image and more
🔁 Follow pagination, "load more" and infinite scroll
📧 Grab emails, phone numbers, links, images and tables in one click
⏰ Save recipes, schedule runs, process lists of URLs

📊 EXPORT ANYWHERE
CSV • JSON • XLSX • Markdown • copy to a spreadsheet

🔒 PRIVATE BY DESIGN
✅ Everything runs locally in your browser
✅ No account, analytics or ads
✅ Access is granted site by site

🚀 COMING TO THE CHROME WEB STORE

🔗 LINKS
🌐 Extension page: https://ion301.com/en/tools/ionscrape/
❓ Help: https://ion301.com/en/tools/ionscrape/help/
💻 Source code: https://github.com/nocnystroz/IonScrape

📝 CHANGELOG
https://github.com/nocnystroz/IonScrape/blob/master/CHANGELOG.md

⚠️ Please respect each website's terms of service and data protection law.

#webscraping #chromeextension #nocode"""
DESC_PL = f"""🔎 Wskaż, kliknij i wyeksportuj dane ze stron – bez kodu, konta i chmury.

IonScrape to rozszerzenie Chrome działające w panelu bocznym. Wykrywa powtarzające się elementy (produkty, ogłoszenia, wyniki), proponuje kolumny i daje gotową tabelę.

⚡ CO POTRAFI
🎯 Automatycznie wykrywa listy albo pozwala wskazać elementy
💡 Proponuje kolumny: tytuł, cena, link, obraz i inne
🔁 Obsługuje paginację, „pokaż więcej” i nieskończone przewijanie
📧 Wyciąga e-maile, telefony, linki, obrazy i tabele jednym kliknięciem
⏰ Zapisuje przepisy, działa według harmonogramu i na listach adresów

📊 EKSPORT DOKĄD CHCESZ
CSV • JSON • XLSX • Markdown • kopiowanie do arkusza

🔒 PRYWATNOŚĆ
✅ Wszystko działa lokalnie w Twojej przeglądarce
✅ Bez konta, analityki i reklam
✅ Dostęp nadajesz osobno dla każdej strony

🚀 WKRÓTCE W CHROME WEB STORE

🔗 LINKI
🌐 Strona wtyczki: https://ion301.com/pl/narzedzia/ionscrape/
❓ Pomoc: https://ion301.com/pl/narzedzia/ionscrape/help/
💻 Kod źródłowy: https://github.com/nocnystroz/IonScrape

📝 LISTA ZMIAN
https://github.com/nocnystroz/IonScrape/blob/master/CHANGELOG.md

⚠️ Przestrzegaj regulaminów serwisów i przepisów o ochronie danych.

#webscraping #chrome #nocode"""
TAGS = ['IonScrape', 'web scraper', 'web scraping', 'chrome extension', 'no code scraper', 'data extraction',
        'export to CSV', 'export to Excel', 'email extractor', 'table scraper', 'lead generation', 'scraping bez kodowania',
        'wtyczka chrome', 'pobieranie danych ze stron']
META = {
    'snippet': {'title': TITLE_EN, 'description': DESC_EN, 'tags': TAGS, 'categoryId': '28',
                'defaultLanguage': 'en', 'defaultAudioLanguage': 'en'},
    'localizations': {'pl': {'title': TITLE_PL, 'description': DESC_PL}},
    # niepubliczny: działa w formularzu Chrome Web Store; publiczny po publikacji wtyczki
    'status': {'privacyStatus': 'unlisted', 'selfDeclaredMadeForKids': False, 'embeddable': True,
               'license': 'youtube', 'publicStatsViewable': True, 'containsSyntheticMedia': False},
    'paidProductPlacementDetails': {'hasPaidProductPlacement': False},
}


def main():
    env = dotenv_values(os.path.join(sys.argv[1], '.env'))
    r = requests.post('https://oauth2.googleapis.com/token', timeout=30, data={
        'client_id': env['YT_CLIENT_ID'], 'client_secret': env['YT_CLIENT_SECRET'],
        'refresh_token': env['YT_REFRESH_TOKEN'], 'grant_type': 'refresh_token'})
    if not r.ok:
        sys.exit(f"token: {r.json().get('error')}")
    h = {'Authorization': f"Bearer {r.json()['access_token']}"}

    if os.path.exists(DONE):  # bez duplikatów przy ponownym uruchomieniu
        vid = json.load(open(DONE))['id']
        print('już wgrany:', vid)
        if '--update-text' in sys.argv:  # tytuły, opisy, tagi; statusu nie rusza
            body = {'id': vid, 'snippet': META['snippet'], 'localizations': META['localizations']}
            u = requests.put(f'{API}/videos', params={'part': 'snippet,localizations'}, json=body, headers=h, timeout=60)
            print('aktualizacja:', u.status_code, '' if u.ok else u.text[:300])
    else:
        path = os.path.join(HERE, 'ionscrape-promo-en.mp4')
        r = requests.post(f'{UP}/videos', params={'uploadType': 'resumable', 'part': ','.join(META)}, json=META, timeout=60,
                          headers={**h, 'X-Upload-Content-Type': 'video/mp4', 'X-Upload-Content-Length': str(os.path.getsize(path))})
        if not r.ok:
            sys.exit(f'start uploadu: {r.status_code} {r.text[:500]}')
        with open(path, 'rb') as f:
            r = requests.put(r.headers['Location'], data=f, headers={**h, 'Content-Type': 'video/mp4'}, timeout=600)
        if not r.ok:
            sys.exit(f'upload: {r.status_code} {r.text[:500]}')
        vid = r.json()['id']
        json.dump({'id': vid}, open(DONE, 'w'))
        print('wgrany:', vid)

        with open(os.path.join(HERE, 'thumbnail.png'), 'rb') as f:
            r = requests.post(f'{UP}/thumbnails/set', params={'videoId': vid}, data=f, headers={**h, 'Content-Type': 'image/png'}, timeout=120)
        print('miniatura:', r.status_code, '' if r.ok else r.text[:300])
        for lang, name in (('en', 'English'), ('pl', 'Polski')):
            body = {'snippet': {'videoId': vid, 'language': lang, 'name': name, 'isDraft': False}}
            with open(os.path.join(HERE, f'captions-{lang}.srt'), 'rb') as f:
                r = requests.post(f'{UP}/captions', params={'part': 'snippet', 'uploadType': 'multipart'}, headers=h, timeout=120,
                                  files={'metadata': (None, json.dumps(body), 'application/json'),
                                         'media': ('c.srt', f.read(), 'application/octet-stream')})
            print('napisy', lang, r.status_code, '' if r.ok else r.text[:300])

    r = requests.get(f'{API}/videos', headers=h, timeout=30, params={'part': 'snippet,status,localizations', 'id': vid})
    v = r.json()['items'][0]
    print(json.dumps({'kanal': v['snippet']['channelTitle'], 'tytul': v['snippet']['title'], 'status': v['status'],
                      'jezyki': list(v.get('localizations', {})), 'url': f'https://youtu.be/{vid}'}, ensure_ascii=False, indent=1))


main()
