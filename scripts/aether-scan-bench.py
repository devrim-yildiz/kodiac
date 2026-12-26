#!/usr/bin/env python3
"""AETHER scan benchmark: synthetic library, throwaway database, cold and warm scan.

Usage: aether-scan-bench.py [binary] [file-count]. Prints JSON. Never touches a
configured library; everything lives in a temporary directory that is removed.
"""
import json, os, signal, sqlite3, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BINARY = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'target/release/kodiac'
COUNT = int(sys.argv[2]) if len(sys.argv) > 2 else 60
PORT = int(os.environ.get('AETHER_SCAN_PORT', '18297'))


def main():
    with tempfile.TemporaryDirectory(prefix='kodiac-aether-scan-') as directory:
        root = Path(directory)
        media = root / 'media'
        media.mkdir()
        seed = root / 'seed.mkv'
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '20', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', str(seed)], check=True)
        data = seed.read_bytes()
        for n in range(COUNT):
            (media / f'Bench Film {n:03} (2020).mkv').write_bytes(data)
        password = root / 'password'
        password.write_text('scan-bench-password')
        password.chmod(0o600)
        db = root / 'bench.db'
        env = {k: v for k, v in os.environ.items() if not k.startswith(('TMDB_', 'ADMIN_'))}
        command = [str(BINARY), '--media-path', str(media), '--db-path', str(db), '--metadata-path', str(root / 'metadata'), '--admin-password-file', str(password), '--scan-interval-seconds', '0', '--hw-accel', 'software', '--bind', '127.0.0.1', '--port', str(PORT)]
        started = time.monotonic()
        process = subprocess.Popen(command, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            while True:
                if process.poll() is not None: raise RuntimeError('server exited')
                try:
                    conn = sqlite3.connect(db)
                    done = conn.execute('SELECT count(*) FROM libraries WHERE last_scan_at IS NOT NULL').fetchone()[0]
                    conn.close()
                    if done: break
                except sqlite3.Error: pass
                if time.monotonic() - started > 600: raise RuntimeError('cold scan timed out')
                time.sleep(.02)
            cold = time.monotonic() - started
            login = urllib.request.Request(f'http://127.0.0.1:{PORT}/api/v1/login', data=json.dumps({'username': 'admin', 'password': 'scan-bench-password'}).encode(), headers={'content-type': 'application/json'})
            with urllib.request.urlopen(login) as response:
                cookie = response.headers['set-cookie'].split(';')[0]
            warm = []
            for _ in range(3):
                # The scanner worker may still own the lock right after startup.
                for _ in range(100):
                    began = time.monotonic()
                    try:
                        with urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{PORT}/api/v1/scan', method='POST', headers={'cookie': cookie})) as response:
                            report = json.load(response)
                        break
                    except urllib.error.HTTPError as error:
                        if error.code != 503: raise
                        time.sleep(.2)
                warm.append(time.monotonic() - began)
            print(json.dumps({'files': COUNT, 'cold_scan_including_startup_seconds': round(cold, 3), 'warm_rescan_seconds': [round(n, 3) for n in warm], 'warm_rescan_median_seconds': round(sorted(warm)[1], 3), 'indexed': report.get('indexed')}, indent=2))
        finally:
            process.send_signal(signal.SIGTERM)
            try: process.wait(timeout=10)
            except subprocess.TimeoutExpired: process.kill()

if __name__ == '__main__':
    main()
