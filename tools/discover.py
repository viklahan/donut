import socket
import struct
import re
import ipaddress
import subprocess
import requests
import concurrent.futures
import logging

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
log = logging.getLogger("discover")

import os
import sys
from pathlib import Path

try:
    from dotenv import load_dotenv
    load_dotenv(Path(__file__).resolve().parents[1] / ".env")
except ImportError:
    pass

API = os.getenv("DONUT_API_URL", "http://localhost:8000").rstrip("/") + "/api/v1"
# Needs an admin-scope key: backend/manage.py create-key discover --scope admin
API_KEY = os.getenv("DONUT_ADMIN_KEY", "")

def onvif_discover(timeout=4):
    msg = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" '
        'xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" '
        'xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" '
        'xmlns:dn="http://www.onvif.org/ver10/network/wsdl">'
        '<e:Header>'
        '<w:MessageID>uuid:84ede3de-7dec-11d0-c360-f01234567890</w:MessageID>'
        '<w:To e:mustUnderstand="true">urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>'
        '<w:Action e:mustUnderstand="true">http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action>'
        '</e:Header>'
        '<e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body>'
        '</e:Envelope>'
    )
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
    s.settimeout(timeout)
    s.sendto(msg.encode(), ("239.255.255.250", 3702))
    found = {}
    try:
        while True:
            data, addr = s.recvfrom(65535)
            text = data.decode(errors="ignore")
            urls = re.findall(r"http://[^\s<]+", text)
            ip = addr[0]
            if urls:
                found[ip] = urls[0]
                log.info(f"ONVIF device at {ip} -> {urls[0]}")
    except socket.timeout:
        pass
    finally:
        s.close()
    return found

def get_local_subnet():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.connect(("8.8.8.8", 80))
    ip = s.getsockname()[0]
    s.close()
    return ipaddress.ip_network(ip + "/24", strict=False), ip

def check_host(ip):
    ports = [554, 8554, 80, 8000, 8080]
    open_ports = []
    for p in ports:
        sk = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sk.settimeout(0.25)
        if sk.connect_ex((str(ip), p)) == 0:
            open_ports.append(p)
        sk.close()
    return str(ip), open_ports

def port_scan(subnet):
    log.info(f"scanning {subnet} ...")
    results = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=200) as ex:
        for ip_str, ports in ex.map(check_host, [str(h) for h in subnet.hosts()]):
            if ports:
                results.append((ip_str, ports))
    return results

def register(name, rtsp_url, location="auto-discovered"):
    """Registered inactive: the URL is a guess, so enable it in the dashboard once verified."""
    try:
        r = requests.post(f"{API}/cameras",
            json={"name": name, "rtsp_url": rtsp_url, "location": location,
                  "description": "auto-discovered", "is_active": False},
            headers={"X-API-Key": API_KEY}, timeout=10)
        if r.status_code == 201:
            log.info(f"registered {name} (inactive)")
        elif r.status_code == 409:
            log.info(f"{name} already registered")
        else:
            log.warning(f"{name}: {r.status_code} {r.text[:80]}")
    except Exception as e:
        log.error(f"register failed: {e}")

def main():
    if not API_KEY:
        sys.exit("Set DONUT_ADMIN_KEY (backend/manage.py create-key discover --scope admin)")
    log.info("=== ONVIF discovery ===")
    onvif = onvif_discover()
    log.info("=== port scan ===")
    subnet, myip = get_local_subnet()
    scanned = port_scan(subnet)
    candidates = set(onvif.keys()) | {ip for ip, ports in scanned if 554 in ports or 8554 in ports}
    candidates.discard(myip)
    log.info(f"candidates: {sorted(candidates)}")
    for ip in sorted(candidates):
        guess = f"rtsp://{ip}:554/stream1"
        register(f"cam_{ip.replace('.', '_')}", guess, location=ip)
    log.info("done.")

if __name__ == "__main__":
    main()