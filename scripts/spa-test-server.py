#!/usr/bin/env python3
"""Codex, 2026-10-21. Isolated real-server browser fixture; no production data."""
import json
import http.server
import threading
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import tempfile
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
BINARY = Path(os.environ.get('SPA_BINARY', ROOT / 'target/release/kodiac'))
PORT = int(os.environ.get('SPA_TEST_PORT', '18197'))
BIND = os.environ.get('SPA_TEST_BIND', '127.0.0.1')


def artwork(path, title, color, landscape=False):
    width, height = (1600, 900) if landscape else (600, 900)
    path.write_text(f'''<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">
<defs><linearGradient id="sky" x2="0.4" y2="1"><stop stop-color="{color}"/><stop offset="1" stop-color="#111a25"/></linearGradient><linearGradient id="fog" x2="0" y2="1"><stop stop-color="#d5ddd0" stop-opacity=".1"/><stop offset="1" stop-color="#142027"/></linearGradient></defs>
<rect width="100%" height="100%" fill="url(#sky)"/><circle cx="{width*.72}" cy="{height*.27}" r="{width*.16}" fill="#f6ebcd" opacity=".6"/>
<path d="M0 {height*.7} L{width*.22} {height*.38} L{width*.43} {height*.68} L{width*.66} {height*.45} L{width} {height*.72} V{height} H0Z" fill="#172a32"/>
<path d="M0 {height*.8} L{width*.29} {height*.62} L{width*.55} {height*.84} L{width*.8} {height*.61} L{width} {height*.8} V{height} H0Z" fill="url(#fog)"/>
<path d="M{width*.49} {height*.71}v{height*.2}" stroke="#071318" stroke-width="{width*.012}"/><circle cx="{width*.49}" cy="{height*.7}" r="{width*.012}" fill="#071318"/>
<text x="{width*.08}" y="{height*.91}" font-family="sans-serif" font-weight="600" font-size="{width*.075}" fill="#ebe8d9" letter-spacing="{width*.007}">{title.upper()}</text></svg>''')


def srt_time(seconds):
    ms = round(seconds * 1000)
    return f'{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02},{ms % 1000:03}'


def aether_fixture(conn, media, library, item):
    """AETHER: an anime series as real Matroska with Japanese and German audio and three
    untitled German subtitle tracks (full dialogue, positioned ASS signs with an embedded
    font, SDH), plus JPEG artwork. Roles must be found from content alone."""
    work = media.parent
    season = media / 'Anime' / 'Sternenfahrt' / 'Season 1'
    season.mkdir(parents=True, exist_ok=True)
    runtime = 720
    (work / 'full.srt').write_text(''.join(f'{n + 1}\n{srt_time(n * 2.3 + 1)} --> {srt_time(n * 2.3 + 2.8)}\nDas ist Dialogzeile {n}.\n\n' for n in range(300)))
    (work / 'sdh.srt').write_text(''.join(f'{n + 1}\n{srt_time(n * 2.3 + 1)} --> {srt_time(n * 2.3 + 2.8)}\n{"[Tür knallt]" if n % 6 == 0 else f"Das ist Dialogzeile {n}."}\n\n' for n in range(300)))
    def ass_time(s): return f'{int(s // 3600)}:{int(s // 60) % 60:02}:{s % 60:05.2f}'
    (work / 'signs.ass').write_text('[Script Info]\nScriptType: v4.00+\nPlayResX: 640\nPlayResY: 360\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Sign,DejaVu Sans,44,&H0000FFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,3,0,8,10,10,10,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n' + ''.join(f'Dialogue: 0,{ass_time(n * 48 + 0.5)},{ass_time(n * 48 + 44)},Sign,,0,0,0,,{{\\pos(320,70)\\c&H00FF00&}}SCHILD {n}\n' for n in range(15)))
    first = season / 'Sternenfahrt - S01E01.mkv'
    font = next((f for f in [os.environ.get('KODIAC_TEST_FONT', ''), '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/dejavu/DejaVuSans.ttf', '/usr/share/fonts/TTF/DejaVuSans.ttf', '/System/Library/Fonts/Supplemental/Arial.ttf'] if f and os.path.isfile(f)), None)
    command = ['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=12', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000', '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000', '-i', str(work / 'full.srt'), '-i', str(work / 'signs.ass'), '-i', str(work / 'sdh.srt'),
               '-map', '0:v', '-map', '1:a', '-map', '2:a', '-map', '3', '-map', '4', '-map', '5', '-t', str(runtime), '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '24', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '64k', '-c:s:0', 'srt', '-c:s:1', 'ass', '-c:s:2', 'srt',
               '-metadata:s:a:0', 'language=jpn', '-metadata:s:a:1', 'language=ger', '-disposition:a:0', 'default', '-disposition:a:1', '0',
               '-metadata:s:s:0', 'language=ger', '-metadata:s:s:1', 'language=ger', '-metadata:s:s:2', 'language=ger', '-disposition:s:0', '0', '-disposition:s:1', '0', '-disposition:s:2', '0']
    if font: command += ['-attach', font, '-metadata:s:t:0', 'mimetype=application/x-truetype-font', '-metadata:s:t:0', 'filename=DejaVuSans.ttf']
    subprocess.run(command + [str(first)], check=True)
    second = season / 'Sternenfahrt - S01E02.mkv'
    os.link(first, second)
    probe = json.loads(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=index,codec_name,codec_type,width,height,channels,sample_rate:stream_tags=language,title:stream_disposition=default,forced', '-of', 'json', str(first)], check=True, capture_output=True).stdout)
    streams = json.dumps([s for s in probe['streams'] if s['codec_type'] != 'attachment'], separators=(',', ':'))
    subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'gradients=s=600x900:c0=0x2b4a8c:c1=0xd9742b:x0=0:y0=0:x1=600:y1=900', '-frames:v', '1', str(media / 'sternenfahrt.jpg')], check=True)
    subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'gradients=s=1600x900:c0=0x2b4a8c:c1=0xd9742b:x0=0:y0=0:x1=1600:y1=900', '-frames:v', '1', str(media / 'sternenfahrt-wide.jpg')], check=True)
    for episode, path, title in [(1, first, 'Aufbruch'), (2, second, 'Zwischen den Sternen')]:
        item(f'sternenfahrt-1-{episode}', title, 'northstar', path, 'Sternenfahrt', 1, episode)
        conn.execute("UPDATE media_items SET is_anime=1,container='mkv',runtime_seconds=?,streams_json=?,size_bytes=?,poster_path=?,backdrop_path=?,added_at=3000 WHERE id=?",
                     (runtime, streams, first.stat().st_size, str(media / 'sternenfahrt.jpg'), str(media / 'sternenfahrt-wide.jpg'), f'sternenfahrt-1-{episode}'))
    conn.execute("UPDATE shows SET poster_path=?,backdrop_path=? WHERE title='Sternenfahrt'", (str(media / 'sternenfahrt.jpg'), str(media / 'sternenfahrt-wide.jpg')))


def wait_for_analysis(db, process):
    """Wait until the background worker classified the AETHER series and hashed its artwork.
    A binary without migration 0010 has no such tables; then there is nothing to wait for."""
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline and process.poll() is None:
        try:
            conn = sqlite3.connect(db)
            done = conn.execute("SELECT (SELECT count(*) FROM subtitle_analysis WHERE media_item_id LIKE 'sternenfahrt-%'),(SELECT count(*) FROM artwork_palettes WHERE path LIKE '%sternenfahrt%')").fetchone()
            conn.close()
            if done[0] >= 2 and done[1] >= 2: return
        except sqlite3.OperationalError as error:
            if 'no such table' in str(error): return
        time.sleep(.2)


def main():
    with tempfile.TemporaryDirectory(prefix='kodiac-spa-fixture-') as directory:
        root = Path(directory)
        media = root / 'media'
        media.mkdir()
        password = root / 'password'
        password.write_text('ui-test-password-only')
        password.chmod(0o600)
        film = media / 'Afterlight.mp4'
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=480x270:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000', '-map', '0:v', '-map', '1:a', '-map', '2:a', '-t', '90', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', str(film)], check=True)
        sub = media / 'Afterlight.eng.srt'
        sub.write_text('1\n00:00:00,000 --> 00:01:20,000\nA story worth staying for.\n')
        for name, color in [('afterlight', '#667c86'), ('northstar', '#3b6b76'), ('signal', '#89554d'), ('orbit', '#4d5c89'), ('still', '#3a7272')]:
            artwork(media / f'{name}.svg', name, color)
            artwork(media / f'{name}-wide.svg', name, color, True)
        db = root / 'catalog.db'
        env = {k: v for k, v in os.environ.items() if not k.startswith(('TMDB_', 'ADMIN_'))}
        env['RUST_LOG'] = 'kodiac=info'
        command = [str(BINARY), '--media-path', str(media), '--db-path', str(db), '--metadata-path', str(root / 'metadata'), '--admin-password-file', str(password), '--scan-interval-seconds', '0', '--hw-accel', 'software', '--bind', BIND, '--port', str(PORT)]
        with (root / 'server.log').open('w+') as log:
            process = subprocess.Popen(command, env=env, stdout=log, stderr=subprocess.STDOUT)
            def stop(*_):
                if process.poll() is None: process.send_signal(signal.SIGTERM)
            signal.signal(signal.SIGTERM, stop)
            signal.signal(signal.SIGINT, stop)
            try:
                deadline = time.monotonic() + 25
                while True:
                    if process.poll() is not None: raise RuntimeError('Fixture server exited')
                    try:
                        with urllib.request.urlopen(f'http://127.0.0.1:{PORT}/api/v1/health', timeout=1): pass
                        conn = sqlite3.connect(db)
                        scanned = conn.execute('SELECT count(*) FROM libraries WHERE last_scan_at IS NOT NULL').fetchone()[0]
                        if scanned: break
                        conn.close()
                    except (OSError, sqlite3.Error): pass
                    if time.monotonic() > deadline: raise RuntimeError('Fixture initialization timed out')
                    time.sleep(.1)
                streams = json.dumps([
                    {'index': 0, 'codec_type': 'video', 'codec_name': 'h264', 'width': 3840, 'height': 2160, 'color_transfer': 'smpte2084'},
                    {'index': 1, 'codec_type': 'audio', 'codec_name': 'aac', 'channels': 2, 'tags': {'language': 'eng'}, 'disposition': {'default': 1}},
                    {'index': 2, 'codec_type': 'audio', 'codec_name': 'aac', 'channels': 2, 'tags': {'language': 'deu'}},
                    {'index': 3, 'codec_type': 'subtitle', 'codec_name': 'subrip', 'external_path': str(sub), 'tags': {'language': 'eng'}},
                ])
                conn.execute('PRAGMA foreign_keys=ON')
                conn.execute('DELETE FROM media_items')
                library = conn.execute('SELECT id FROM libraries LIMIT 1').fetchone()[0]
                plot = 'At the edge of a changing world, a quiet discovery sets an extraordinary journey in motion. Some stories stay with you long after the screen goes dark.'
                def item(identifier, title, art, path, series=None, season=None, episode=None):
                    conn.execute('INSERT INTO media_items(id,library_id,path,kind,title,plot,year,runtime_seconds,series_name,season,episode,poster_path,backdrop_path,container,video_codec,audio_codec,streams_json,size_bytes,modified_ns,scan_generation,probe_version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                        (identifier, library, str(path), 'episode' if series else 'movie', title, plot, 2026, 90, series, season, episode, str(media / f'{art}.svg'), str(media / f'{art}-wide.svg'), 'mp4', 'h264', 'aac', streams, film.stat().st_size, 'fixture', 'fixture', 1))
                for n in range(5200):
                    title = ['Afterlight', 'A Quiet Orbit', 'Before the Dawn'][n] if n < 3 else f'Library Film {n:04}'
                    item(f'movie-{n:04}', title, ['afterlight', 'orbit', 'signal', 'northstar'][n % 4], film if n == 0 else media / f'fixture-film-{n}.mp4')
                for show, art in [('Northstar', 'northstar'), ('The Signal', 'signal')]:
                    for season in [1, 2]:
                        for episode in [1, 2, 3]:
                            path = media / f'{show}.S{season:02}E{episode:02}.mp4'
                            os.link(film, path)
                            item(f'{art}-{season}-{episode}', ['The Arrival', 'An Open Door', 'A Distant Light'][episode - 1], art, path, show, season, episode)
                genres = json.dumps([{'id': 878, 'name': 'Science Fiction'}, {'id': 18, 'name': 'Drama'}])
                conn.execute('UPDATE movies SET genres_json=?', (genres,))
                conn.execute('UPDATE shows SET overview=?,genres_json=?', (plot, genres))
                conn.execute("INSERT INTO profiles(id,user_id,name) SELECT 'guests',id,'Guests' FROM users LIMIT 1")
                conn.execute("INSERT INTO playback_history(profile_id,media_item_id,position_ticks) SELECT id,'movie-0000',120000000 FROM profiles WHERE is_default=1")
                conn.execute("INSERT INTO playback_history(profile_id,media_item_id,position_ticks) VALUES('guests','northstar-1-1',180000000)")
                conn.execute("UPDATE media_items SET added_at=1000")
                conn.execute("UPDATE media_items SET added_at=2000 WHERE id IN('movie-0000','movie-0001','movie-0002','movie-0003','movie-0004')")
                conn.execute("UPDATE media_items SET rating=8.4 WHERE id='movie-0000'")
                conn.execute("UPDATE media_items SET rating=8.1 WHERE id='movie-0001'")
                conn.execute("INSERT INTO collections(id,title) VALUES('afterlight','The Afterlight Collection')")
                conn.execute("INSERT INTO collection_movies VALUES('afterlight','movie-0000'),('afterlight','movie-0001')")
                conn.execute("INSERT INTO people(name,bio) VALUES('Mira Chen','A filmmaker exploring the quiet spaces between science and memory.')")
                conn.execute("INSERT INTO item_people VALUES('movie-0000','Mira Chen','Director')")
                conn.execute("UPDATE media_items SET chapters_json=? WHERE id='northstar-1-1'",(json.dumps([{'start_time':'0','end_time':'8','tags':{'title':'Intro'}}]),))
                os.link(film,media / 'Afterlight.trailer.mp4')
                subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','sine=frequency=220:duration=4','-q:a','5',str(media / 'theme.mp3')],check=True)
                anime = media / 'Anime'
                anime.mkdir(exist_ok=True)
                os.link(film, anime / 'Orbit.mp4')
                conn.execute("UPDATE media_items SET is_anime=1,path=? WHERE id='movie-0001'", (str(anime / 'Orbit.mp4'),))
                for identifier, source in conn.execute("SELECT id,path FROM media_items WHERE series_name='Northstar'"):
                    os.link(source, anime / f'{identifier}.mp4')
                conn.execute("UPDATE media_items SET is_anime=1,path=? || '/' || id || '.mp4' WHERE series_name='Northstar'", (str(anime),))
                conn.execute("UPDATE media_items SET episode_label='2-3',episode_end=3 WHERE id='northstar-1-2'")
                conn.execute("UPDATE media_items SET episode_label='3.5' WHERE id='northstar-1-3'")
                aether_fixture(conn, media, library, item)
                conn.commit(); conn.close()
                wait_for_analysis(db, process)
                class Ready(http.server.BaseHTTPRequestHandler):
                    def do_GET(self):
                        self.send_response(200); self.end_headers(); self.wfile.write(b'ready')
                    def log_message(self, *_): pass
                readiness=http.server.ThreadingHTTPServer((BIND,PORT+1),Ready)
                threading.Thread(target=readiness.serve_forever,daemon=True).start()
                print(f'SPA fixture ready at http://127.0.0.1:{PORT} (5,200 films + 3 shows).', flush=True)
                process.wait()
            finally:
                stop()
                try: process.wait(timeout=10)
                except subprocess.TimeoutExpired: process.kill(); process.wait()

if __name__ == '__main__':
    main()
