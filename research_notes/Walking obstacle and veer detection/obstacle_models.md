# Perception models for walking obstacle detection (Strider)

Scope: model/algorithm side of detecting obstacles in front of a blind or low-vision pedestrian, given an ESP32-CAM OV2640 (VGA, JPEG q12, ~10 fps over Wi-Fi), a laptop CPU now, an iPhone later. Current pipeline: YOLOE-26n (~190 ms), Depth Anything (~780 ms) and YOLOE-26m (~271 ms) on every frame; on a real walk the CPU was pinned and 0 obstacles were confirmed. Research date: 2026-12-01. Tool budget was limited (~17 calls), so some topics rely on one source; those are flagged.

## Q1. What does the literature recommend for VIP obstacle detection? (user-supplied sources first)

### Takeaway
Published VIP obstacle work is mostly "fine-tune a closed-set YOLO on a small sidewalk-obstacle dataset" (YOLOv7/v8 class, ~0.75–0.82 mAP50 on ~15 classes). These papers rarely report on-device latency or field tests. Newer systems (2024–2025) pair a detector with monocular depth, or use depth alone to find a free path, and the depth-only path approach is the only one here with a BLV user study.

### Cited Findings
- **Reddit r/computervision thread (v6mxvn, ~June 2022):** could not be retrieved; reddit.com and old.reddit.com both blocked automated fetching. Its contents are **unverified / not summarized**. — [Reddit thread](https://www.reddit.com/r/computervision/comments/v6mxvn/any_recommendation_for_obstacles_detection/)
- **YOLO-OD (Wang et al., Sensors 24(23):7621, published 28 Nov 2024):**
  - Architecture: YOLOv8 plus a Feature Weighting Block, an Adaptive Bottleneck Block, a KAN-PAFPN neck and a CBAM-enhanced head.
  - Data: trained on a 6,276-image public road-obstacle dataset with 4 classes (car 22,318 instances, person 53,756, traffic cone 1,176, pothole 1,719), on 2x RTX 3090 for 150 epochs at 640 px. — [PMC11645096](https://pmc.ncbi.nlm.nih.gov/articles/PMC11645096)
- **YOLO-OD results:**
  - YOLO-OD: mAP 30.02, mAP50 43.32, mAP_small 20.96, at 59.15 GFLOPs and 48.32M params.
  - Baseline YOLOv8-s: 28.51 mAP at 14.27 GFLOPs and 11.14M params.
  - YOLOv10-n: 29.1 mAP at only 8.25 GFLOPs and 2.69M params.
  - So YOLO-OD gains about 1 mAP over YOLOv10-n at about 7x the compute.
  - Not reported: FPS, latency, precision/recall, on-device tests, user studies, distance estimation. — [PMC11645096](https://pmc.ncbi.nlm.nih.gov/articles/PMC11645096)
- **He and Saha, "Investigating YOLO Models Towards Outdoor Obstacle Detection for Visually Impaired People" (arXiv 2312.07571, Dec 2023):**
  - Data: the "Obstacle Dataset" (Tang et al. 2023), built for "recognition of obstacles on blind sidewalk". It has 5,066 train / 1,583 test / 1,266 val images from VOC, COCO, TT100K and field photos.
  - 15 classes: stop sign, person, bicycle, bus, truck, car, motorbike, reflective cone, ashcan, warning column, spherical roadblock, pole, dog, tricycle, fire hydrant.
  - Training: Tesla T4, batch 8, only 25 epochs. — [arXiv 2312.07571 HTML](https://arxiv.org/html/2312.07571)
- **He and Saha results (P / R / mAP50):**

  | Model | Precision | Recall | mAP50 |
  |---|---|---|---|
  | YOLOv5 | 0.781 | 0.682 | 0.742 |
  | YOLOv6 | 0.786 | 0.714 | 0.784 |
  | YOLOv7 | 0.786 | 0.778 | 0.817 |
  | YOLOv8 | 0.80 | 0.682 | 0.758 |
  | YOLO-NAS-S | 0.789 | 0.594 | 0.667 |
  | YOLO-NAS-L | 0.785 | 0.627 | 0.698 |

  - The abstract calls YOLOv8 "best" on precision alone, but YOLOv7 led on recall and mAP50.
  - No inference speed was measured. — [arXiv 2312.07571 HTML](https://arxiv.org/html/2312.07571); [abstract](https://arxiv.org/abs/2312.07571)
- **He and Saha, threshold effect:** raising YOLO-NAS-M's score threshold to 0.7 gave 93.16% precision but only 43.87% recall. This illustrates that a high threshold trades away misses. — [arXiv 2312.07571 HTML](https://arxiv.org/html/2312.07571)
- **PathFinder (Das et al., arXiv 2504.20976 v2, Oct 2025):**
  - Method: no detector. A monocular depth map is reduced to a 15x15 patch grid. A greedy search starts at the bottom-centre and moves up while depth does not decrease, and it returns the longest, straightest free path.
  - Speed: 0.38–0.40 s per image indoors and 1.1–1.3 s outdoors on a smartphone (model unnamed).
  - Accuracy: heading MAE about 26° and accuracy 37–38% on a 30-image subset. That beats Gemini-1.5-pro, which had 37.5–41° MAE and took 5.75 s.
  - User study, 15 BLV participants: 12/15 (80%) ranked PathFinder first. Users complained about delayed updates when obstacles change quickly, and about dim light.
  - Caveats: the depth model is unnamed, the eval sets are small, there was no comparison with object detectors, and there are internal inconsistencies. — [arXiv 2504.20976](https://arxiv.org/html/2504.20976)
- **Anjom et al., "Embedded Real-time Object Alert System for Visually Impaired: A Monocular Depth Estimation based Approach" (arXiv 2507.08165, July 2025):** combines a transfer-learned depth model and detector, quantized for embedded use. It reports mAP50 0.801. Architecture, hardware and latency were not available from the abstract. — [arXiv 2507.08165](https://arxiv.org/abs/2507.08165)
- **Other designs (from search snippets, not verified in full text):**
  - SIGHT (ICHORA 2024) pairs YOLOv8 with MiDaS depth for audio feedback. — [ResearchGate](https://www.researchgate.net/publication/380931787_From_Pixels_to_Paths_SIGHT_-_A_Vision_Based_Navigation_Aid_for_the_Visually_Impaired)
  - LWICW auto-labels walkable areas from monocular camera trajectory, using Depth Anything V2 to filter occluded poses and SAM 2 for masks on Mapillary images. — [Springer](https://link.springer.com/chapter/10.1007/978-3-032-00986-9_23)
  - WalkGPT (CVPR 2026) combines depth-aware segmentation with a VLM and introduces the PAVE dataset. — [arXiv 2603.10703](https://arxiv.org/pdf/2603.10703)
  - ForeSightGuide (arXiv 2608.18993) is an anticipatory, low-redundancy guidance framework (not read). — [arXiv 2608.18993](https://arxiv.org/pdf/2608.18993)

### Inferences
- The VIP-specific detector literature is benchmark-driven, typically still images at 640 px+. These are not egocentric, low-quality, moving video frames. Expect real-world precision and recall on an OV2640 collar camera to be well below the reported 0.75–0.82 mAP50.
- The recurring architecture is detector + depth, or depth/free-space only. The one paper with a BLV user study used depth-only free-path guidance. Users preferred it, despite only about 38% exact-heading accuracy.
- Architectural tweaks (YOLO-OD) buy about 1–1.5 mAP at several times the compute. For Strider, model size and frame rate matter more than such add-ons.

### Gaps
- Reddit thread content (blocked).
- Neither user-supplied paper reports latency, field walking tests, or results on low-res/JPEG input.
- I found no ASSETS/CHI field study that measures obstacle-detection false-alarm rates per walking minute.

## Q2. Closed-set fine-tuned YOLO vs open-vocabulary (YOLO-World, YOLOE, Grounding DINO)

### Takeaway
Open-vocabulary models trade a lot of accuracy for flexibility. YOLOE-26n is only 24.7 LVIS mAP zero-shot, and on unusual domains zero-shot detectors average under 10 mAP (RF100-VL). Fine-tuning, even few-shot, clearly beats prompting. For a fixed list of poles, bollards and similar objects, a fine-tuned small closed-set (or YOLOE-fine-tuned) model is the expected winner on both accuracy and speed.

### Cited Findings
- **YOLOE-26 zero-shot LVIS minival, 640 px, text prompt (from the YOLO26 paper):**

  | Model | mAP50-95 | Params | FLOPs |
  |---|---|---|---|
  | YOLOE-26n | 24.7 | 3.9M | 6.1B |
  | YOLOE-26s | 30.8 | 10.7M | 21.9B |
  | YOLOE-26m | 35.4 | 21.3M | 70.6B |
  | YOLOE-26l | 37.8 | 25.5M | 89.0B |
  | YOLOE-26x | 40.6 | 55.2M | 197.7B |

  — [Ultralytics YOLOE docs](https://docs.ultralytics.com/models/yoloe/)
- **YOLOE-26 prompt-free variants** are much weaker: 26n-pf 16.6, 26m-pf 25.7 mAP50-95. — [Ultralytics YOLOE docs](https://docs.ultralytics.com/models/yoloe/)
- **YOLOE vs YOLO-Worldv2 on the same split:**
  - YOLO-Worldv2 scores S 24.4, M 32.4, L 35.5.
  - The original YOLOE paper claims YOLOE-v8s beats YOLO-Worldv2-S by 3.5 AP at 1/3 the training cost and 1.4x the speed. — [Ultralytics YOLOE docs](https://docs.ultralytics.com/models/yoloe/)
- **YOLOE cost notes from the docs:**
  - The listed FLOPs exclude region-text similarity, so cost grows with prompt count. The docs' own CPU test (yoloe-26s-seg) shows forward time +19% going from 80 to 1,203 classes, and +89% at 4,585 classes.
  - Released `-seg.pt` checkpoints are heavier than the paper's detection configuration. For example, yoloe-26l-seg is 35.4M params / 142B FLOPs, versus 25.5M / 89B in the table. Strider likely pays for an unused mask head if it uses the -seg checkpoints.
  - — [Ultralytics YOLOE docs](https://docs.ultralytics.com/models/yoloe/)
- **YOLOE classes are fixed at export.** Exported models bake in their prompts, and `save_prompt_embeddings()` avoids loading the text encoder at inference. The page gives no linear-probe vs full-fine-tune accuracy numbers. — [Ultralytics YOLOE docs](https://docs.ultralytics.com/models/yoloe/)
- **YOLOE transfer to COCO:** fine-tuned YOLOE-v8l gains +0.6 box AP over closed-set YOLOv8-L with about 4x less training time (YOLOE paper, via docs). Fine-tuning YOLOE is therefore at least as good as closed-set training. — [Ultralytics YOLOE docs](https://docs.ultralytics.com/models/yoloe/)
- **Roboflow100-VL (Robicheaux et al., arXiv 2505.20612, NeurIPS 2025), zero-shot results:**
  - Most zero-shot and few-shot methods "struggle to reach 10% mAP averaged over the 100 datasets".
  - GroundingDINO (~300M params) was best zero-shot and beat Qwen2.5-VL-72B.
  - Exact per-model numbers were not retrieved; the figures here come from abstract/summary snippets. — [arXiv 2505.20612](https://arxiv.org/html/2505.20612v3); [NeurIPS poster](https://neurips.cc/virtual/2025/poster/121741)
- **Roboflow100-VL, fine-tuned results:** GroundingDINO fine-tuned on just 10 examples per dataset gave the best overall performance, exceeding YOLO variants by over 10 mAP in that few-shot setting. The authors attribute weak zero-shot results to unusual concepts. — [arXiv 2505.20612](https://arxiv.org/html/2505.20612v3)

### Inferences
- **Fine-tuning beats prompting** for a fixed, known obstacle vocabulary; this is very likely. Bollards, warning columns and sign posts are "unusual concepts" relative to LVIS/COCO frequency. The Obstacle Dataset (Q4) already contains pole, warning column, spherical roadblock (≈ bollard), fire hydrant, ashcan (bin) and cone classes, and fine-tuned YOLOv7/v8 reached 0.76–0.82 mAP50 on it.
- **Recommended path:** fine-tune one small model (YOLO26n/s or YOLOE-26s with set classes) on Obstacle Dataset + SANPO-derived boxes + a few hundred labelled OV2640 frames. Export it with fixed classes (ONNX/OpenVINO on laptop, CoreML on iPhone). Then drop YOLOE-26m from the per-frame loop entirely, and run it only offline or on keyframes for map building if open-vocab is still wanted.
- **Run one detector per frame, not two.** YOLOE-26m (70.6B FLOPs) is about 11.5x YOLOE-26n (6.1B FLOPs) per the table. Running both per frame is the main CPU cost after depth.

### Gaps
- No published head-to-head of YOLOE/YOLO-World zero-shot vs a fine-tuned YOLO specifically on poles/bollards.
- No Ultralytics CPU ms numbers for YOLOE-26 / YOLO26 were captured here; the Ultralytics YOLO26 page would have them (not fetched).
- RF100-VL fully-supervised YOLO numbers were not retrieved.

## Q3. Class-agnostic approaches: depth, free-space, ground plane, flow/TTC — "anything in my corridor within X m" vs "what is it"

### Takeaway
Depth Anything V2 Small (24.8M params) runs about 31 ms on an iPhone Neural Engine (FP16 CoreML). The ~780 ms on laptop CPU is a deployment problem, not a model-size limit. A corridor test on depth (with a ground-plane/free-space mask) gives class-agnostic coverage of things detectors miss. Evidence from the one BLV study favours path/free-space guidance. Detection labels are best treated as an add-on, for naming and mapping.

### Cited Findings
- **Depth Anything V2 (Yang et al., arXiv 2406.09414, NeurIPS 2024)** spans 25M to 1.3B params. Small is about 25M params with about 60 ms on V100, versus Base at 335M / 213 ms (figures from a search snippet of the paper's figure, not re-verified). — [arXiv 2406.09414](https://www.arxiv.org/pdf/2406.09414)
- **Apple CoreML Depth Anything V2 Small:**
  - Size: 24.8M params, F32 99.2 MB or F16 49.8 MB.
  - FP16 latency: iPhone 12 Pro Max 31.1 ms, iPhone 15 Pro Max 33.9 ms, M1 Max 32.8 ms, M3 Max 24.6 ms (mostly Neural Engine).
  - Eval resolution: 518x396. — [HF apple/coreml-depth-anything-v2-small](https://huggingface.co/apple/coreml-depth-anything-v2-small)
- **Comparison depth models (from the Depth Pro runtime table, via snippet; hardware not stated):**
  - Metric3D v2: about 1.378B params, about 1300 ms at 616x1064.
  - ZoeDepth: about 340M params, about 236 ms at 384x512.
  - Another paper lists ZoeDepth at 335M / 113 ms and a Metric3D variant at 412M / 194 ms, so the configurations differ.
  - — [Depth Pro arXiv 2410.02073](https://arxiv.org/pdf/2410.02073)
- **Laptop-CPU timing for metric depth:** on a laptop CPU (i7-8665U, fp32), Depth Anything V2 Metric-Outdoor-Small took about 6.2 s per frame at 518x1722 and about 1.2 s at 294x980. CPU cost scales strongly with input resolution. (Snippet; source paper is arXiv 2611.06899 or similar, not verified.) — [arXiv 2611.06899](https://arxiv.org/pdf/2611.06899)
- **PathFinder (depth-only free path, 15x15 grid) results:** BLV users preferred it (12/15). The authors note that coarse patches miss small or irregular obstacles, and users reported lag when obstacles change fast. — [arXiv 2504.20976](https://arxiv.org/html/2504.20976)
- **LWICW (walkable-area labelling):** shows walkable-area segmentation labels can be auto-generated from the walker's own trajectory (monocular poses + Depth Anything V2 + SAM 2), and compares them against Grounded SAM 2 zero-shot. — [Springer LWICW](https://link.springer.com/chapter/10.1007/978-3-032-00986-9_23)
- **SANPO dense labels:** SANPO provides dense depth and 30-class panoptic labels (road, sidewalk, curb, poles, bike racks, trees, etc.) from a chest-mounted ZED-2i. That suits training or evaluating walkable-surface segmentation and depth for a chest camera. — [SANPO arXiv 2309.12172](https://arxiv.org/html/2309.12172v2); [Google Research blog](https://research.google/blog/sanpo-a-scene-understanding-accessibility-navigation-pathfinding-obstacle-avoidance-dataset/)

### Inferences
- **Proposed design: a corridor check on depth.**
  - Use relative depth from DAv2-Small at reduced input (e.g. 266–308 px wide). On laptop CPU this should cut the ~780 ms several-fold; that is an estimate, so measure it.
  - Fit a ground plane on the bottom-centre region, or a short-term median of it. Use the collar tilt estimate Strider already computes, plus the walker's height, for scale.
  - Flag any non-ground pixels that rise above the plane inside a trapezoid corridor (about shoulder width plus margin) within X m.
  - This answers "is anything in my path" for classes no detector knows: low branches, open car doors, construction, A-frame signs.
- **Optional add-on: time-to-collision.** Time-to-collision from the frame-to-frame scale change of tracked boxes, or from depth decrease, can prioritise warnings. No source was retrieved for this (see Gaps).
- **Run depth at a lower rate than detection.** For example, run depth at about 3–5 Hz on keyframes and the detector at 10 Hz, sharing one decoded, resized frame. Do not run all three models serially per frame.
- **On iPhone this becomes cheap.** Both DAv2-Small (~31 ms) and a small YOLO on the ANE fit in a 10 fps budget. The constraint moves from compute to Wi-Fi/JPEG quality.

### Gaps
- No found study directly compares a corridor/free-space detector with an object detector for VIP obstacle recall or false alarms.
- No retrieved numbers for optical-flow/TTC methods on egocentric pedestrian video.
- No verified CPU benchmark of DAv2-Small (relative) at small input; the 6.2 s/1.2 s figures are for the metric variant at large inputs.
- Small/fast depth alternatives (e.g. Depth Anything V2 distilled/mobile variants, Lite-Mono) were not researched within budget.

## Q4. Datasets for sidewalk obstacles and blind navigation

### Takeaway
Best starting points:
- **Obstacle Dataset (Tang et al. 2023):** about 7.9k images, 15 classes including pole, warning column, spherical roadblock, hydrant, ashcan and cone.
- **SANPO (Google, WACV 2025):** chest-camera egocentric video with depth + 30-class panoptic labels including poles, bike racks, trees and sidewalk/curb.
- **Mapillary street imagery:** a source used for walkable-area work.

### Cited Findings
- **Obstacle Dataset (Tang et al. 2023), "for the recognition of obstacles on blind sidewalk":**
  - 5,066 train / 1,583 test / 1,266 val images, mostly ≤1500x1500 px.
  - 15 classes: stop sign, person, bicycle, bus, truck, car, motorbike, reflective cone, ashcan, warning column, spherical roadblock, pole, dog, tricycle, fire hydrant. — [arXiv 2312.07571 HTML](https://arxiv.org/html/2312.07571)
- **Road obstacle dataset used by YOLO-OD:** 6,276 images in COCO format, with car/person/traffic cone/pothole. — [PMC11645096](https://pmc.ncbi.nlm.nih.gov/articles/PMC11645096)
- **SANPO-Real:** 701 sessions from a head-mounted ZED Mini plus a chest-mounted ZED-2i. Every frame has depth (CREStereo dense + ZED sparse), and 112K frames carry temporally consistent panoptic labels. — [SANPO arXiv](https://arxiv.org/html/2309.12172v2)
- **SANPO-Synthetic:** 113K frames with pixel-accurate depth and panoptic masks. — [SANPO arXiv](https://arxiv.org/html/2309.12172v2)
- **SANPO taxonomy:** 30 classes covering surfaces (road, sidewalk, curb), fences (guard rails, walls, gates), obstacles (poles, bike racks, trees) and creatures. — [Google Research blog](https://research.google/blog/sanpo-a-scene-understanding-accessibility-navigation-pathfinding-obstacle-avoidance-dataset/)
- **PAVE (WalkGPT, CVPR 2026):** a pedestrian-navigation dataset with depth-aware segmentation; details not retrieved. — [arXiv 2603.10703](https://arxiv.org/pdf/2603.10703)
- **Mapillary street-level imagery:** used for walkable-area segmentation labels in LWICW. — [Springer LWICW](https://link.springer.com/chapter/10.1007/978-3-032-00986-9_23)

### Inferences
- SANPO is the closest match to Strider's camera position (chest-mounted, walking, egocentric video). It is the best choice for evaluating a corridor/depth approach, and for converting pole/bike-rack/tree panoptic masks into boxes to fine-tune a detector.
- The Obstacle Dataset covers the exact mapping classes (pole, bollard-like "spherical roadblock" / "warning column", hydrant, bin), but as still photos. Mixing it with SANPO frames plus about 200–500 self-captured OV2640 frames should reduce the domain gap.

### Gaps
- Not checked: Cityscapes/Mapillary Vistas pole/bollard class specifics, licences, and whether the Obstacle Dataset is publicly downloadable.
- No dedicated bollard-only dataset found within budget.

## Q5. Low-resolution / compressed (OV2640 JPEG) effects and thresholds

### Takeaway
Detectors tolerate moderate JPEG well, then degrade "first gradually, then suddenly" at low quality, and small and distant objects suffer most. At VGA, thin poles at distance are exactly the small-object case. Thresholds should be calibrated on real OV2640 frames, using a low per-frame threshold plus temporal confirmation instead of a single high cut-off.

### Cited Findings
- **Gandor and Nalepa, "First Gradually, Then Suddenly" (Sensors 22(3):1104, 2022):** tested 9 detectors. JPEG is "generally friendly" to detectors, but detection degrades more than classification as quality drops, with a sharp drop past a point. — [MDPI Sensors 22/3/1104](https://www.mdpi.com/1424-8220/22/3/1104); [PMC8840351](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC8840351/)
- **arXiv 2404.12330:** even weak compression (high JPEG quality) measurably reduces detection performance. — [arXiv 2404.12330](https://arxiv.org/pdf/2404.12330)
- **arXiv 2205.08002 (infrared imagery):** tiny and small objects are more sensitive to compression than medium and large ones. — [arXiv 2205.08002](https://arxiv.org/pdf/2205.08002)
- **YOLOv5 studies:** models trained on uncompressed frames lose accuracy on JPEG/H.265 input, especially at low quality ([arXiv 2308.05234](https://arxiv.org/pdf/2308.05234)), and break down past a compression point under H.264 ([arXiv 2211.05805](https://arxiv.org/pdf/2211.05805)).
- **Precision/recall trade-off from He and Saha:** a 0.7 threshold gave 93% precision but 44% recall for YOLO-NAS-M. — [arXiv 2312.07571 HTML](https://arxiv.org/html/2312.07571)

### Inferences
- Fine-tuning on (or augmenting with) the actual OV2640 JPEG output is the most direct fix for the domain gap: JPEG-quality augmentation, blur, and low-light noise.
- Pick thresholds from a precision-recall curve on a few hundred labelled Strider frames. For example, take the threshold that keeps per-frame recall at or above about 0.8, then rely on N-of-M temporal confirmation to restore precision.
- The "0 obstacles confirmed" result on the walk is consistent with a pinned CPU yielding few processed frames, combined with a confirmation rule needing several consecutive hits. Re-test with frame-rate logging before blaming the model. (This inference about Strider's pipeline is not verified against the code.)

### Gaps
- No study found specifically on OV2640/ESP32-CAM image quality vs detector confidence.
- The esp32-camera JPEG "quality 12" setting was not mapped to a standard libjpeg quality value in any retrieved source (the driver scale is believed to be 0–63, lower = better; unverified here).

## Q6. Temporal confirmation / tracking (ByteTrack, Kalman) and motion blur

### Takeaway
Use a lightweight tracker (ByteTrack-style two-stage association with a Kalman motion model) and confirm an obstacle after k hits in a window. ByteTrack's key idea is to keep low-score boxes for association, which matches the low-threshold-plus-confirmation strategy recommended in Q5.

### Cited Findings
- **ByteTrack (Zhang et al., ECCV 2022, arXiv 2110.06864), method:** associates high-score boxes first, then matches unmatched tracklets to low-score boxes by motion similarity. This recovers occluded or weak detections while discarding background.
- **ByteTrack, results:**
  - MOT17 test: 80.3 MOTA, 77.3 IDF1, 63.1 HOTA at 30 FPS on V100.
  - MOT20 test: 77.8 MOTA.
  - Adding BYTE to 9 trackers improved IDF1 by 1–10 points.
  - — [arXiv 2110.06864](https://www.arxiv.org/pdf/2110.06864); [GitHub](https://github.com/hustvl/ByteTrack)
- **ByteTrack ablation:** on MOT17 half-val, CenterTrack + BYTE raised IDF1 from 64.2 to 74.0 and cut ID switches from 528 to 144. — [arXiv 2110.06864](https://ar5iv.arxiv.org/html/2110.06864)
- **PathFinder user feedback:** users complained about delayed updates when obstacles change quickly, so temporal smoothing must not add too much lag. — [arXiv 2504.20976](https://arxiv.org/html/2504.20976)

### Inferences
- **Confirmation rule.** At 10 fps, a 3-of-5-frame rule adds about 0.3–0.5 s of latency. At walking speed (~1.3 m/s) that is about 0.5 m, which is acceptable if the warning range is ≥2–3 m.
- **Ego-motion and data needs.** Because the camera moves with the torso, the Kalman model should allow large image motion; the IMU/tilt estimate could compensate. The tracker also needs consistent frame rate, which reinforces "one detector per frame".
- **Motion blur.** No source was retrieved. A plausible approach is to reject or down-weight frames by a sharpness metric (Laplacian variance) and to train with blur augmentation. Unverified.

### Gaps
- No retrieved study on tracking/temporal filtering specifically for VIP wearable obstacle alerts, or on motion-blur handling for chest cameras.
- No numbers for OC-SORT/BoT-SORT alternatives or Kalman-only baselines captured.
