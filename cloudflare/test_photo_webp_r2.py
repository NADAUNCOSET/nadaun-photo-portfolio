"""Unit & regression tests for photo_webp_r2.py, compress_photos.py, and setup_portfolio.py duplicate guards."""
from __future__ import annotations

import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image

HERE = Path(__file__).resolve().parent
SITE_ROOT = HERE.parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
if str(SITE_ROOT) not in sys.path:
    sys.path.insert(0, str(SITE_ROOT))

import compress_photos  # noqa: E402
import photo_webp_r2 as pwr  # noqa: E402
import setup_portfolio  # noqa: E402


def _make_jpg_bytes(color: tuple[int, int, int], size=(320, 240)) -> bytes:
    img = Image.new("RGB", size, color)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=92)
    return buf.getvalue()


class PhotoWebpDuplicateGuardTest(unittest.TestCase):
    def test_extract_index_cover_keys_and_detect_live_etag_conflict(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            idx = tmp_path / "index.html"
            idx.write_text(
                "const PROJECTS = [\n"
                "  { id:1008, name:'KSG', category:'Family', year:'2024', cover:'images/portfolio/Family/20240301_김성기/00.webp', photos: imgs('Family/20240301_김성기', 1) },\n"
                "  { id:1020, name:\"OTHER\", category:\"Portrait\", year:'2025', cover:'images/portfolio/Portrait/20250101_other/00.webp?v=2', photos: imgs(\"Portrait/20250101_other\", 2) }\n"
                "];\n",
                encoding="utf-8",
            )
            entries = pwr.extract_index_cover_keys(idx)
            self.assertEqual(len(entries), 2)
            self.assertEqual(entries[0]["key"], "photo/portfolio/Family/20240301_김성기/00.webp")

            img_bytes = _make_jpg_bytes((120, 40, 200))
            webp_bytes, _ = pwr.encode_webp_under_limit(img_bytes)
            cand_md5 = pwr.md5_bytes(webp_bytes)

            def fake_head(url: str) -> str:
                if "20240301" in url:
                    return f'"{cand_md5}"'
                return '"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"'

            existing = pwr.fetch_existing_cover_etags(idx, head_fn=fake_head)
            items_new = [
                {
                    "source": "/tmp/A2.jpg",
                    "targetKey": "photo/portfolio/Family/20250301_김성기/00.webp",
                    "sha256": pwr.sha256_bytes(webp_bytes),
                    "md5": cand_md5,
                }
            ]
            conflicts = pwr.find_cover_etag_conflicts(items_new, existing)
            self.assertEqual(len(conflicts), 1)
            self.assertEqual(conflicts[0]["matches"][0]["key"], "photo/portfolio/Family/20240301_김성기/00.webp")

            # Same target key should NOT count as a cross-project conflict (idempotent check)
            items_same = [
                {
                    "source": "/tmp/A2.jpg",
                    "targetKey": "photo/portfolio/Family/20240301_김성기/00.webp",
                    "sha256": pwr.sha256_bytes(webp_bytes),
                    "md5": cand_md5,
                }
            ]
            self.assertEqual(pwr.find_cover_etag_conflicts(items_same, existing), [])

    def test_cli_blocks_intra_batch_duplicates_and_existing_cover_conflict(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            src_dup = tmp_path / "dup_batch"
            src_dup.mkdir()
            raw = _make_jpg_bytes((10, 150, 80))
            (src_dup / "01.jpg").write_bytes(raw)
            (src_dup / "02.jpg").write_bytes(raw)

            with self.assertRaises(SystemExit) as cm:
                pwr.main(
                    [
                        "--src-dir",
                        str(src_dup),
                        "--r2-prefix",
                        "photo/portfolio/Family/20261218_dup",
                        "--sequential",
                        "--skip-cover-dup-check",
                    ]
                )
            self.assertIn("입력 폴더 내 중복 이미지", str(cm.exception))

            # Single unique image, but conflicting with existing cover ETag in index.html
            src_one = tmp_path / "one_cover"
            src_one.mkdir()
            (src_one / "A2.jpg").write_bytes(raw)
            webp_bytes, _ = pwr.encode_webp_under_limit(raw)
            cand_md5 = pwr.md5_bytes(webp_bytes)
            idx = tmp_path / "index.html"
            idx.write_text(
                "const PROJECTS = [\n"
                "  { id:1008, name:'KSG', category:'Family', year:'2024', cover:'images/portfolio/Family/20240301_김성기/00.webp', photos: imgs('Family/20240301_김성기', 1) }\n"
                "];\n",
                encoding="utf-8",
            )
            fake_map = {
                cand_md5: [
                    {
                        "id": 1008,
                        "name": "KSG",
                        "rel": "Family/20240301_김성기/00.webp",
                        "key": "photo/portfolio/Family/20240301_김성기/00.webp",
                    }
                ]
            }
            with patch.object(pwr, "fetch_existing_cover_etags", return_value=fake_map):
                with self.assertRaises(SystemExit) as cm2:
                    pwr.main(
                        [
                            "--src-dir",
                            str(src_one),
                            "--r2-prefix",
                            "photo/portfolio/Family/20250301_김성기",
                            "--sequential",
                            "--index-html",
                            str(idx),
                            "--check-existing-covers",
                        ]
                    )
            self.assertIn("기존 라이브 대표 이미지와 바이너리 중복", str(cm2.exception))

    def test_compress_photos_and_setup_portfolio_block_duplicates(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            raw_a = _make_jpg_bytes((220, 80, 30))
            raw_b = _make_jpg_bytes((30, 80, 220))

            # 1) compress_photos blocks duplicate source files inside input folder
            dup_in = tmp_path / "in_dup"
            dup_in.mkdir()
            (dup_in / "a.jpg").write_bytes(raw_a)
            (dup_in / "b.jpg").write_bytes(raw_a)
            res = subprocess.run(
                [sys.executable, "-B", str(SITE_ROOT / "compress_photos.py"), str(dup_in), str(tmp_path / "out_dup")],
                capture_output=True,
                text=True,
                encoding="utf-8",
            )
            self.assertEqual(res.returncode, 2)
            self.assertIn("바이너리 중복 파일", res.stdout)

            # 2) setup_portfolio blocks cross-project duplicate cover
            src_1 = tmp_path / "proj1"
            src_2 = tmp_path / "proj2"
            dst_root = tmp_path / "portfolio"
            src_1.mkdir()
            src_2.mkdir()
            (src_1 / "A2.jpg").write_bytes(raw_a)
            (src_2 / "A2.jpg").write_bytes(raw_a)
            (src_2 / "B2.jpg").write_bytes(raw_b)

            line1, cnt1 = setup_portfolio.build_webp_project(src_1, dst_root, "Family", "20240301_test", "TEST", "2024", 1001)
            self.assertEqual(cnt1, 1)
            self.assertIn("00.webp", line1)

            with self.assertRaises(ValueError) as cm:
                setup_portfolio.build_webp_project(src_2, dst_root, "Family", "20250301_test", "TEST", "2025", 1002)
            self.assertIn("기존 로컬 프로젝트 대표 이미지와 바이너리 중복 차단", str(cm.exception))
            self.assertFalse((dst_root / "Family" / "20250301_test" / "00.webp").exists())

    def test_deterministic_srgb_icc_and_worker_compat_md5_conflict(self):
        raw = _make_jpg_bytes((90, 140, 210))
        icc1 = pwr.deterministic_srgb_icc()
        icc2 = compress_photos.deterministic_srgb_icc()
        self.assertEqual(icc1, icc2)
        self.assertEqual(icc1[24:36], b"\x00" * 12)

        worker_md5 = pwr.worker_compat_webp_md5(raw)
        webp_bytes, _ = pwr.encode_webp_under_limit(raw)
        existing = {
            worker_md5: [
                {
                    "id": 1008,
                    "name": "KSG",
                    "rel": "Family/20240301_김성기/00.webp",
                    "key": "photo/portfolio/Family/20240301_김성기/00.webp",
                }
            ]
        }
        items = [
            {
                "source": "/tmp/A2.jpg",
                "targetKey": "photo/portfolio/Family/20260301_김성기/00.webp",
                "sha256": pwr.sha256_bytes(webp_bytes),
                "md5": pwr.md5_bytes(webp_bytes),
                "altMd5s": [worker_md5],
            }
        ]
        conflicts = pwr.find_cover_etag_conflicts(items, existing)
        self.assertEqual(len(conflicts), 1)
        self.assertEqual(conflicts[0]["matches"][0]["key"], "photo/portfolio/Family/20240301_김성기/00.webp")

    def test_portfolio_r2_path_and_setup_category_validation(self):
        # Valid canonical category path passes
        self.assertEqual(
            pwr.validate_portfolio_r2_path(
                "photo/portfolio/Actor Profile/20221022_JULIE",
                expected_category="Actor Profile",
            ),
            "Actor Profile",
        )
        # Non-portfolio asset key (e.g. brand logo) passes without category folder
        self.assertEqual(pwr.validate_portfolio_r2_path("photo/nadaun_logo.webp", is_file_key=True), "")

        # Category != R2 folder category is blocked
        with self.assertRaises(ValueError) as cm_mm:
            pwr.validate_portfolio_r2_path(
                "photo/portfolio/Business Profile/20221022_JULIE",
                expected_category="Actor Profile",
            )
        self.assertIn("카테고리·폴더 경로 불일치", str(cm_mm.exception))

        # Non-canonical category folder name (wrong casing / typo) is blocked
        with self.assertRaises(ValueError) as cm_bad:
            pwr.validate_portfolio_r2_path("photo/portfolio/actor profile/20221022_JULIE")
        self.assertIn("공식 카테고리 목록과 불일치", str(cm_bad.exception))

        # Missing category folder segment is blocked
        with self.assertRaises(ValueError) as cm_flat:
            pwr.validate_portfolio_r2_path("photo/portfolio/20221022_JULIE")
        self.assertIn("카테고리/프로젝트 폴더가 누락", str(cm_flat.exception))

        # CLI blocks mismatched --category vs --r2-prefix before encoding/uploading
        with tempfile.TemporaryDirectory() as tmp:
            src_dir = Path(tmp) / "julie"
            src_dir.mkdir()
            (src_dir / "01.jpg").write_bytes(_make_jpg_bytes((80, 120, 160)))
            with self.assertRaises(SystemExit) as cm_cli:
                pwr.main(
                    [
                        "--src-dir",
                        str(src_dir),
                        "--r2-prefix",
                        "photo/portfolio/Business Profile/20221022_JULIE",
                        "--category",
                        "Actor Profile",
                        "--sequential",
                        "--skip-cover-dup-check",
                    ]
                )
            self.assertIn("카테고리·폴더 경로 검증 실패", str(cm_cli.exception))

            # setup_portfolio rejects invalid category or nested slash slug
            with self.assertRaises(ValueError) as cm_cat:
                setup_portfolio.build_webp_project(src_dir, Path(tmp) / "out", "actor profile", "20221022_JULIE", "JULIE", "2022", 1179)
            self.assertIn("공식 카테고리가 아닙니다", str(cm_cat.exception))

            with self.assertRaises(ValueError) as cm_slug:
                setup_portfolio.build_webp_project(src_dir, Path(tmp) / "out", "Actor Profile", "Business Profile/20221022_JULIE", "JULIE", "2022", 1179)
            self.assertIn("단일 폴더명", str(cm_slug.exception))


if __name__ == "__main__":
    unittest.main()
