# Sample files

Public CityGML samples shown in the **Samples…** menu, downloaded unchanged (only renamed) on 2026-10-22; the two
`OGC-v2_Appearance/` samples and their images on 2026-12-12 (image file names kept, since the GML files refer to them).
They are third-party data and are **not** covered by the viewer's MIT licence (`LICENSE` in the project root).

| File | Version | What it exercises | Source | Licence |
|---|---|---|---|---|
| `OGC-v2_Building_LOD2.gml` | 2.0 | Small LOD2 building with Roof / Wall / Ground surfaces | [OGC CityGML 3.0 GML Encoding examples](https://github.com/opengeospatial/CityGML3.0-GML-Encoding/tree/master/resources/examples/Examples-from-CityGML-2.0/building/CityGMLv2) | none stated ¹ |
| `OGC-v2_Building_and_Garage_LOD2.gml` | 2.0 | BuildingPart, TIN terrain | OGC examples | none stated ¹ |
| `OGC-v2_Building_LOD4.gml` | 2.0 | LOD4 interior: rooms, doors, windows (section plane) | OGC examples | none stated ¹ |
| `OGC-v3_BuildingUnits_Storeys_xlink.gml` | 3.0 | `Storey` / `BuildingUnit` objects (storey filter) | OGC examples | none stated ¹ |
| `OGC-v3_Building_LOD2_attributes.gml` | 3.0 | 3.0 generic attributes, `con:Height` | OGC examples | none stated ¹ |
| `OGC-v3_FZK-Haus_LOD3_interior.gml` | 3.0 | FZK-Haus (Forschungszentrum Karlsruhe, now KIT, created by Karl-Heinz Häfele), 14.6k polygons, furniture, rooms | OGC examples | none stated ¹ |
| `OGC-v3_Opera-Lyon_LOD2.gml` | 3.0 | Real building (Lyon), EPSG:3946 | OGC examples | none stated ¹ |
| `OGC-v3_Road_over_Bridge_LOD2.gml` | 3.0 | Transportation, Bridge, CityObjectRelation (no CRS in file) | OGC examples | none stated ¹ |
| `TUM-v3_Transportation.gml` | 3.0 | Road network (Sections, Intersections, TrafficSpaces) | [tum-gis/citygml3.0-transportation-examples](https://github.com/tum-gis/citygml3.0-transportation-examples) | none stated ¹ |
| `OGC-v2_Appearance/OGC-v2_Appearance_Summer-Winter.gml` | 2.0 | Appearance: Summer / Winter themes, `ParameterizedTexture` (TexCoordList, TexCoordGen), `GeoreferencedTexture`, `X3DMaterial`, xlinked surface data. Images: `facade.png`, `front_back_*.png`, `ground_*.png` | [OGC CityGML 2.0 appearance examples](https://schemas.opengis.net/citygml/examples/2.0/appearance/) (`Appearance-EPSG25832.gml`) | none stated ¹ |
| `citygml4j-v3_LOD2_Buildings.gml` | 3.0 | 100 LOD2 buildings | [citygml4j samples](https://github.com/citygml4j/citygml4j/tree/master/citygml4j-samples/input/datasets) | [Apache-2.0](LICENSE-Apache-2.0.txt) ² |
| `3DCityDB_Potsdam_LOD1.gml` | 1.0 | 97 LOD1 buildings, CityGML 1.0 | [3DCityDB importer-exporter samples](https://github.com/3dcitydb/importer-exporter/tree/master/resources/samples) | [Apache-2.0](LICENSE-Apache-2.0.txt) ² |

¹ Checked 2026-10-22 (and 2026-12-12 for schemas.opengis.net, whose CityGML ReadMe states no licence; the site footer
reads "All Rights Reserved"): neither the OGC `CityGML3.0-GML-Encoding` repository nor `tum-gis/citygml3.0-transportation-examples`
has a LICENSE file, licence badge or licence statement in its README. The files are published there as example data for
the CityGML standard and are redistributed here unchanged, with attribution, for testing and demonstration only. All rights
remain with their authors. If you hold rights to one of these files and want it removed, please open an issue and it
will be taken down.

² Licensed under the Apache License, Version 2.0 (full text in [`LICENSE-Apache-2.0.txt`](LICENSE-Apache-2.0.txt)), as
declared by the source repository. Neither repository ships a NOTICE file. The files are unchanged except for their names.
