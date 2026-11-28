#!/usr/bin/env python3
"""Servidor local para probar la aplicación.

  python3 serve.py            -> http://localhost:8000  (la cámara funciona en localhost, solo en ESTE equipo)
  python3 serve.py --https    -> https://<IP-de-tu-red>:8443 con certificado autofirmado (requiere openssl)

Para el celular, la opción más fiable es un túnel HTTPS o un hosting estático (ver README).
"""
import argparse, http.server, os, socket, ssl, subprocess, sys

class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.svg': 'image/svg+xml', '.js': 'text/javascript', '.json': 'application/json'}
    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()

def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(('10.255.255.255', 1)); return s.getsockname()[0]
    except Exception:
        return '127.0.0.1'
    finally:
        s.close()

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--https', action='store_true', help='servir con HTTPS (certificado autofirmado)')
    ap.add_argument('--port', type=int, default=None)
    a = ap.parse_args()
    os.chdir(os.path.dirname(os.path.abspath(__file__)))
    port = a.port or (8443 if a.https else 8000)
    httpd = http.server.ThreadingHTTPServer(('0.0.0.0', port), Handler)
    ip = lan_ip()
    if a.https:
        if not (os.path.exists('.cert.pem') and os.path.exists('.key.pem')):
            print('Generando certificado autofirmado…')
            try:
                subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-keyout', '.key.pem', '-out', '.cert.pem',
                                '-subj', '/CN=' + ip, '-addext', f'subjectAltName=IP:{ip},DNS:localhost'], check=True, capture_output=True)
            except Exception as e:
                print('No se pudo crear el certificado (¿está instalado openssl?):', e); sys.exit(1)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); ctx.load_cert_chain('.cert.pem', '.key.pem')
        httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
        print(f'\nAbre en el celular (misma red Wi-Fi):  https://{ip}:{port}')
        print('El navegador avisará que el certificado no es de confianza: Avanzado → Continuar.')
        print('Si aun así la cámara no se activa, usa un túnel o hosting HTTPS (README).')
    else:
        print(f'\nAbre en esta computadora:  http://localhost:{port}')
        print(f'(En el celular, http://{ip}:{port} NO permite usar la cámara: falta HTTPS.)')
    print('Ctrl+C para detener.\n')
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print('\nServidor detenido.')

if __name__ == '__main__':
    main()
