# ADR 001 — Sử dụng Pure-Go SQLite (`modernc.org/sqlite`) với `CGO_ENABLED=0`

**Trạng thái:** Đã chốt · **Ngày:** 23/11/2026

## Bối cảnh
Tako cần SQLite (WAL + FTS5) đóng gói trong một binary Go duy nhất trên Windows. Thư viện `mattn/go-sqlite3` yêu cầu CGO (MinGW/GCC trên Windows), làm phức tạp môi trường build và CI.

## Quyết định
Sử dụng **`modernc.org/sqlite`** (Pure Go, `CGO_ENABLED=0`) cho toàn bộ lớp `internal/storage`.

## Bằng chứng
Benchmark Phase 0 ([03-conpty-sqlite-wails-spike.md](../research/03-conpty-sqlite-wails-spike.md)) trên 10.000 sessions giả lập:
- Insert 10.000 bản ghi + FTS5: `186 ms`
- First page 50 dòng: `< 1 ms` (SLO ≤ 1.500 ms)
- FTS5 p95 (hỗ trợ tiếng Việt `unicode61 remove_diacritics 2`): `11,51 ms` (SLO ≤ 300 ms)

## Hệ quả
Build single binary trên Windows nhanh, không cần cài C compiler, vẫn đáp ứng dư dả SLO hiệu năng.
