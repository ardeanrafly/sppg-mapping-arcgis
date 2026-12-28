#!/usr/bin/env python3
"""Konversi & pembersihan data Google Earth KML ke GeoJSON (RFC 7946).

Hanya menggunakan pustaka standar Python 3 (tanpa dependensi eksternal).

Penggunaan:
    python scripts/convert_kml.py
    python scripts/convert_kml.py --input "data/raw/TITIK PM DAN SPPG.kml" --output "data/processed/titik_pm_sppg.geojson"
"""

from __future__ import annotations

import argparse
import html
import json
import re
import sys
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path
from typing import Any

KML_NS = "http://www.opengis.net/kml/2.2"
GX_NS = "http://www.google.com/kml/ext/2.2"
NS = {"k": KML_NS, "gx": GX_NS}

# Pola klasifikasi kategori berdasarkan nama lokasi
EDU_PATTERN = re.compile(
    r"\b("
    r"KB|TK|RA|PAUD|SPS|TPA|TAPAS|"
    r"SD|SDN|SDI|SDS|SDIT|MI|MIN|MIS|MIU|"
    r"SMP|SMPN|SMPS|SMPIT|MTS|MTSN|MTSS|"
    r"SMA|SMAN|SMAS|SMK|SMKN|SMKS|MA|MAN|MAS|SLB|PKBM|"
    r"MADRASAH|SEKOLAH"
    r")\b",
    re.IGNORECASE,
)
SPPG_PATTERN = re.compile(r"\bSPPG\b", re.IGNORECASE)
POSYANDU_PATTERN = re.compile(r"\bPOSYANDU\b", re.IGNORECASE)

# Pola ekstraksi rincian penerima manfaat dari teks <description>
BALITA_PATTERN = re.compile(r"\bbalita\s*[:=\-]?\s*(\d+)", re.IGNORECASE)
BUMIL_PATTERN = re.compile(r"\bbumil\s*[:=\-]?\s*(\d+)", re.IGNORECASE)
BUSUI_PATTERN = re.compile(r"\bbusui\s*[:=\-]?\s*(\d+)", re.IGNORECASE)
BELUM_UPDATE_PATTERN = re.compile(r"belum\s*update", re.IGNORECASE)
DATE_NOTE_PATTERN = re.compile(r"(Data\s+PM\s+(?:Bulan|Per)\s+[^(\n<]+)", re.IGNORECASE)


def clean_html_to_text(raw_html: str | None) -> str:
    """Bersihkan tag HTML dan entitas (&nbsp;, dll.) menjadi teks biasa."""
    if not raw_html:
        return ""
    text = re.sub(r"<(br|li|div|p)\b[^>]*>", "\n", raw_html, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", " ", text)
    text = html.unescape(text)
    text = text.replace("\xa0", " ")
    lines = [re.sub(r"\s+", " ", line).strip() for line in text.splitlines()]
    return "\n".join(line for line in lines if line)


def parse_schema_fields(root: ET.Element) -> dict[str, str]:
    """Petakan nama SimpleField KML ke displayName (mis. 'Akurasi (m)')."""
    mapping: dict[str, str] = {}
    for field in root.findall(".//k:Schema/k:SimpleField", NS):
        name = field.attrib.get("name", "").strip()
        display_node = field.find("k:displayName", NS)
        display_name = (
            display_node.text.strip()
            if display_node is not None and display_node.text
            else name
        )
        if name:
            mapping[name] = display_name
    return mapping


def classify_category(name: str | None) -> str:
    """Klasifikasikan titik ke: SPPG, Satuan Pendidikan, Posyandu, atau Lainnya."""
    if not name or not name.strip():
        return "Lainnya"
    cleaned = name.strip()
    if SPPG_PATTERN.search(cleaned):
        return "SPPG"
    if POSYANDU_PATTERN.search(cleaned):
        return "Posyandu"
    if EDU_PATTERN.search(cleaned):
        return "Satuan Pendidikan"
    return "Lainnya"


def extract_int(pattern: re.Pattern[str], text: str) -> int | None:
    match = pattern.search(text)
    return int(match.group(1)) if match else None


def parse_description_pm(raw_desc: str | None) -> dict[str, Any]:
    """Ekstrak angka Balita, Bumil, Busui, Total PM, dan status pembaruan."""
    desc_text = clean_html_to_text(raw_desc)
    balita = extract_int(BALITA_PATTERN, desc_text)
    bumil = extract_int(BUMIL_PATTERN, desc_text)
    busui = extract_int(BUSUI_PATTERN, desc_text)

    values = [v for v in (balita, bumil, busui) if v is not None]
    has_pm_values = len(values) > 0
    total_pm = sum(values) if has_pm_values else None

    date_match = DATE_NOTE_PATTERN.search(desc_text)
    pm_date_note = date_match.group(1).strip() if date_match else None

    has_belum_update_flag = bool(BELUM_UPDATE_PATTERN.search(desc_text))
    is_incomplete = (balita is None) or (bumil is None) or (busui is None)
    data_belum_update = (
        has_belum_update_flag or (not has_pm_values) or is_incomplete or (not desc_text)
    )

    return {
        "description_text": desc_text or None,
        "pm_date_note": pm_date_note,
        "balita": balita,
        "bumil": bumil,
        "busui": busui,
        "total_pm": total_pm,
        "has_pm_values": has_pm_values,
        "data_belum_update": data_belum_update,
        "has_belum_update_note": has_belum_update_flag,
    }


def extract_accuracy_m(
    placemark: ET.Element, schema_map: dict[str, str]
) -> float | int | None:
    """Ambil nilai 'Akurasi (m)' dari ExtendedData/SchemaData/SimpleData."""
    for simple in placemark.findall(".//k:ExtendedData/k:SchemaData/k:SimpleData", NS):
        field_name = simple.attrib.get("name", "").strip()
        display_name = schema_map.get(field_name, "")
        if "akurasi" in display_name.lower() or "akurasi" in field_name.lower():
            raw_val = (simple.text or "").strip()
            if not raw_val:
                continue
            try:
                num = float(raw_val)
                return int(num) if num.is_integer() else num
            except ValueError:
                return None
    return None


def parse_point_coordinates(placemark: ET.Element) -> tuple[float, float, float | None] | None:
    """Parse koordinat Point KML (lon,lat[,alt]) dalam WGS84."""
    coord_node = placemark.find(".//k:Point/k:coordinates", NS)
    if coord_node is None or not coord_node.text:
        return None
    raw = coord_node.text.strip().split()[0]
    parts = [p.strip() for p in raw.split(",")]
    if len(parts) < 2:
        return None
    lon = float(parts[0])
    lat = float(parts[1])
    alt = float(parts[2]) if len(parts) >= 3 and parts[2] != "" else None
    return lon, lat, alt


def convert_kml_to_geojson(input_path: Path, output_path: Path) -> dict[str, Any]:
    """Konversi file KML menjadi FeatureCollection GeoJSON."""
    tree = ET.parse(input_path)
    root = tree.getroot()
    schema_map = parse_schema_fields(root)

    features: list[dict[str, Any]] = []
    unnamed_counter = 0
    skipped_no_point = 0

    for idx, placemark in enumerate(root.findall(".//k:Placemark", NS), start=1):
        coords = parse_point_coordinates(placemark)
        if coords is None:
            skipped_no_point += 1
            continue

        lon, lat, alt = coords
        kml_id = placemark.attrib.get("id") or f"pm-{idx:03d}"

        name_node = placemark.find("k:name", NS)
        raw_name = (name_node.text or "").strip() if name_node is not None else ""

        gx_mid_node = placemark.find("gx:mid", NS)
        gx_mid = (gx_mid_node.text or "").strip() if gx_mid_node is not None else None

        gx_fid_node = placemark.find("gx:fid", NS)
        gx_fid = (gx_fid_node.text or "").strip() if gx_fid_node is not None else None

        is_unnamed = raw_name == ""
        needs_review = False
        review_reasons: list[str] = []

        if is_unnamed:
            unnamed_counter += 1
            ref_hint = gx_mid or kml_id
            display_name = f"Titik Tanpa Nama #{unnamed_counter} ({ref_hint})"
            needs_review = True
            review_reasons.append("Placemark tidak memiliki <name> (hanya gx:mid/gx:fid)")
        else:
            display_name = re.sub(r"\s+", " ", raw_name)

        kategori = classify_category(raw_name if not is_unnamed else None)
        if kategori == "Lainnya" and not is_unnamed:
            needs_review = True
            review_reasons.append("Kategori tidak cocok dengan pola otomatis (Lainnya)")

        desc_node = placemark.find("k:description", NS)
        raw_desc = desc_node.text if desc_node is not None else None
        pm_info = parse_description_pm(raw_desc)
        akurasi_m = extract_accuracy_m(placemark, schema_map)

        # Bulatkan koordinat ke 7 desimal (~1 cm) untuk GeoJSON bersih
        lon_out = round(lon, 7)
        lat_out = round(lat, 7)
        elev_out = round(alt, 2) if alt is not None else None

        properties: dict[str, Any] = {
            "id": idx,
            "kml_id": kml_id,
            "nama": display_name,
            "nama_asli": raw_name or None,
            "kategori": kategori,
            "latitude": round(lat, 6),
            "longitude": round(lon, 6),
            "elevation_m": elev_out,
            "akurasi_m": akurasi_m,
            "balita": pm_info["balita"],
            "bumil": pm_info["bumil"],
            "busui": pm_info["busui"],
            "total_pm": pm_info["total_pm"],
            "has_pm_values": pm_info["has_pm_values"],
            "pm_date_note": pm_info["pm_date_note"],
            "description_text": pm_info["description_text"],
            "has_belum_update_note": pm_info["has_belum_update_note"],
            "data_belum_update": pm_info["data_belum_update"],
            "is_unnamed": is_unnamed,
            "needs_review": needs_review,
            "review_reason": "; ".join(review_reasons) if review_reasons else None,
            "gx_mid": gx_mid,
            "gx_fid": gx_fid,
        }

        features.append(
            {
                "type": "Feature",
                "geometry": {
                    "type": "Point",
                    "coordinates": [lon_out, lat_out],
                },
                "properties": properties,
            }
        )

    geojson = {
        "type": "FeatureCollection",
        "features": features,
    }

    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("w", encoding="utf-8") as fp:
        json.dump(geojson, fp, ensure_ascii=False, indent=2)

    # Ringkasan validasi
    cat_counts = Counter(f["properties"]["kategori"] for f in features)
    summary = {
        "total_features": len(features),
        "skipped_no_point": skipped_no_point,
        "categories": dict(cat_counts),
        "unnamed_count": sum(1 for f in features if f["properties"]["is_unnamed"]),
        "needs_review_count": sum(1 for f in features if f["properties"]["needs_review"]),
        "data_belum_update_count": sum(
            1 for f in features if f["properties"]["data_belum_update"]
        ),
        "has_pm_values_count": sum(
            1 for f in features if f["properties"]["has_pm_values"]
        ),
        "has_accuracy_count": sum(
            1 for f in features if f["properties"]["akurasi_m"] is not None
        ),
        "total_balita": sum(f["properties"]["balita"] or 0 for f in features),
        "total_bumil": sum(f["properties"]["bumil"] or 0 for f in features),
        "total_busui": sum(f["properties"]["busui"] or 0 for f in features),
        "total_pm": sum(f["properties"]["total_pm"] or 0 for f in features),
    }
    return summary


def main() -> int:
    project_root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description="Konversi KML Google Earth ke GeoJSON")
    parser.add_argument(
        "--input",
        type=Path,
        default=project_root / "data" / "raw" / "TITIK PM DAN SPPG.kml",
        help="Path ke file KML sumber",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=project_root / "data" / "processed" / "titik_pm_sppg.geojson",
        help="Path ke file GeoJSON keluaran",
    )
    args = parser.parse_args()

    if not args.input.exists():
        print(f"ERROR: File KML tidak ditemukan: {args.input}", file=sys.stderr)
        return 1

    summary = convert_kml_to_geojson(args.input, args.output)
    print("=== Ringkasan Konversi KML -> GeoJSON ===")
    print(f"Input           : {args.input}")
    print(f"Output          : {args.output}")
    print(f"Total fitur     : {summary['total_features']} (dilewati non-Point: {summary['skipped_no_point']})")
    print("Distribusi kategori:")
    for cat in ("SPPG", "Satuan Pendidikan", "Posyandu", "Lainnya"):
        print(f"  - {cat:<18}: {summary['categories'].get(cat, 0)}")
    print(f"Titik tanpa nama: {summary['unnamed_count']}")
    print(f"Perlu review    : {summary['needs_review_count']}")
    print(f"Belum update    : {summary['data_belum_update_count']}")
    print(f"Punya angka PM  : {summary['has_pm_values_count']}")
    print(f"Punya Akurasi m : {summary['has_accuracy_count']}")
    print(
        f"Rekap PM terisi : Balita={summary['total_balita']}, "
        f"Bumil={summary['total_bumil']}, Busui={summary['total_busui']}, "
        f"Total={summary['total_pm']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
