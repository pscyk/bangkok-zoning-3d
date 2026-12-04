# Architectural Studio (Bangkok Zone ย.9)

Interactive 3D browser tool for real estate feasibility in **Bangkok Zone ย.9 (High-Density Residential · Thonglor / Sukhumvit 55, Watthana District)**.

Draw any irregular polygon plot directly on the 3D Bangkok map, designate road frontage edges, adjust public road width and building typology, and immediately inspect:
- The **exact 3D legal building envelope** (height-tiered setbacks + MR No. 55 Clause 44 2:1 sky-exposure plane)
- **Three architectural concept designs** (with exact floor-by-floor area schedules summing to total GFA)
- A **10-point statutory Pass/Fail compliance checklist** with Thai legal citations

## Governing Thai Regulations Modeled (in force Dec 2026)
- **Bangkok Comprehensive Plan B.E. 2556 (2013), Clause 16 (Zone ย.9):** Base FAR 7:1 (+up to 20% optional FAR bonus under Cl. 53–55), OSR ≥ 4.5% of GFA (≥50% permeable earth), and 500m BTS TOD exception (nearest of Phrom Phong E5, Thong Lo E6, Ekkamai E7) governing Commercial (>5,000 m² on <12m road / >10,000 m² on <16m road), Office (>10,000 m² on <16m road), and Hotel (>80 rooms on <12m road).
- **Ministerial Regulation No. 55 (B.E. 2543 / amended No. 68):** Clause 5 (4m corner splay advisory for <135° road corners), Clause 33 (30% residential / 10% commercial open space), Clause 41 (road setbacks by ROW width), Clauses 44–46 (2× road distance sky-exposure plane, 63.4°, wider-road rule for corner lots up to 60m), and Clause 50 (height-tiered neighbor setbacks 2m / 3m with openings).
- **Ministerial Regulation No. 33 (B.E. 2535):** High-Rise (≥23m) & Extra-Large (≥10,000 m²) gates (≥10m road / ≥18m for >30,000 m², ≥12m contiguous frontage, 6m perimeter fire lane from grade).
- **BMA Ordinance on Building Control B.E. 2544:** Clause 50 road setbacks, Clause 55 blank-wall clearance (1m ≤9m / 2m 9–23m in Bangkok), and Clause 84 parking minimums (condo, general commercial 1/60 m², office 1/60 m², hotel, townhome).
- **ONEP EIA Notification (2024/2025):** Screening advisory for Condo/Hotel (≥80 units/keys or ≥4,000 m² usable area) and Commercial/Office (≥10,000 m² or ≥23m height).

## Site preview

The initial isometric view uses the same zoning calculation as the editor. The default plot is prerendered at build time. Selecting a different plot or changing its inputs recomputes the analysis in the browser. Select **Open interactive 3D map** to orbit the site, inspect neighboring buildings, or edit plot geometry.

The preview basemap uses 1,101 mapped building footprints and 284 road segments in Thonglor. Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the Open Database License.

## Development

```bash
npm install
npm test
npm run dev
npm run build
```
