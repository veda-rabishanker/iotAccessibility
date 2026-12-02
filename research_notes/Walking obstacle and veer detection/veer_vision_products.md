# Vision-based and hybrid crosswalk alignment for blind pedestrians, plus existing products

Research date: 2026-12-01. About 19 tool calls. Several primary PDFs could not be fetched (ResearchGate 403, NFB 403, SKI PDF 522, AAAI proceedings refused connection), so some findings come from search snippets only. Those are marked **[snippet only]**.

## 1. Zebra and crosswalk detection plus pose/alignment estimation (classical and deep learning)

### Takeaway
The best-documented approaches are (a) Smith-Kettlewell's classical Crosswatch pipeline: edge segments, the horizon from the gravity vector, projection onto the ground plane, then a stripe histogram; and (b) LytNet, a lightweight CNN that regresses the two endpoints of the zebra midline, giving about 6 degrees of angle error at about 16 fps on an iPhone. Modern YOLO and segmentation models detect or segment zebra crossings at 50 fps or more on edge GPUs, but they rarely output heading or offset directly. That geometry step still has to be added by hand.

### Cited Findings
- **Crosswatch, classical, Ivanchenko, Coughlan and Shen, about 2010:**
  - Pipeline: extract straight edge segments, drop those above the horizon, project the rest onto the ground plane, keep the dominant orientation, then histogram bright pixels perpendicular to it. Each peak is a stripe. — [PMC2964893](https://pmc.ncbi.nlm.nih.gov/articles/PMC2964893)
  - Geometry: the horizon comes from the accelerometer's gravity vector. With the known focal length and an assumed camera height of about 1.5 m, the ground plane is reconstructed in meters. No vanishing-point estimation is used; gravity replaces it. — [PMC2964893](https://pmc.ncbi.nlm.nih.gov/articles/PMC2964893)
  - Speed: about 3 fps on a Nokia N95. — [PMC2964893](https://pmc.ncbi.nlm.nih.gov/articles/PMC2964893)
- **Zebra crossings first, then two-stripe:** Earlier Crosswatch work targeted zebras. The 2010–2011 extension handled two-stripe crosswalks, which are harder because only the borders are painted, and added 3D analysis of where the crosswalk sits relative to the user. **[snippet only]** — [PMC2964893](https://pmc.ncbi.nlm.nih.gov/articles/PMC2964893), [Emerald, J. Assistive Technologies 2013](https://emerald.com/insight/content/doi/10.1108/17549451311328808/full/html)
- **ZebraX iPhone app (Mascetti, Ahmetovic and colleagues, Univ. Milan):** Zebra detection triggers an audio tone. Two blind subjects found the zebra crossing in 15 of 15 trials. The app offers two sonification modes and a speech mode for alignment guidance. **[snippet only]** — [arXiv 1506.07272](https://arxiv.org/pdf/1506.07272), [air.unimi.it preprint](https://air.unimi.it/retrieve/handle/2434/429207/669484/preprint.pdf)
- **Zebra detection in satellite and street-level images** (Ahmetovic, Manduchi, Coughlan, Mascetti; ACM TACCESS) was used to pre-map crossings. Publication year not confirmed. **[snippet only]** — [PMC search hit, PMC5531764 / related](https://pmc.ncbi.nlm.nih.gov/articles/PMC5531764)
- **LytNet / ImVisible (Yu et al., 2019):**
  - Dataset: more than 5,000 images from hundreds of Shanghai intersections. Each is labelled with the pedestrian light (5 classes) and the zebra midline as two endpoints. A 4032x3024 full-resolution version has been released. — [GitHub ImVisible](https://github.com/samuelyu2002/imvisible)
  - Angle error: 6.27 degrees for LytNet V1 and 6.15 degrees for V2. — [GitHub ImVisible](https://github.com/samuelyu2002/imvisible)
  - LytNetV2 (MobileNetV3-style: depthwise separable convolutions, squeeze-excite): 96% light-classification accuracy, 6.15 degree mean angle error, 16.34 fps, iOS 11+ prototype. Light color and direction are given as audio and vibration. Seven visually impaired participants gave "above satisfactory" ratings. — [arXiv 1909.09598](https://arxiv.org/abs/1909.09598)
- **Segmentation, 2026 (MDPI Sensors 26(3):770):** Real-time segmentation of tactile paving and zebra crossings on an embedded platform at about 59.2 fps. Zebra results: mIoU 86%; tactile paving mIoU 94%. Built on a guide-assist vehicle, not a wearable. PSPNet in its comparison runs at 75.9 fps, so this is not the fastest model in the table. **[snippet only]** — [MDPI Sensors 26/3/770](https://www.mdpi.com/1424-8220/26/3/770)
- **YOLOv11 multi-modal zebra detection (Cognitive Computation, Springer, 2026):** About 99.8% detection accuracy, 209 fps on a desktop GPU and about 50 fps on a Jetson. This is detection only, with no heading output. **[snippet only]** — [Springer s12559-026-10547-0](https://link.springer.com/article/10.1007/s12559-026-10547-0)
- **Smart cane with YOLOv5 (MDPI Information, 2025):** About 90% zebra recognition accuracy, but only about 1.7 fps in the best configuration. **[snippet only]** — [MDPI Information 16/8/707](https://www.mdpi.com/2078-2489/16/8/707)
- **Cross-Assist, YOLOv2-Tiny mobile app (2024):** Crosswalk accuracy 88.57%. **[snippet only]** — [DergiPark](https://dergipark.org.tr/en/download/article-file/3772089)
- **Semantic segmentation in Son & Weiland's wearable:** Crosswalk and scene segmentation at 74.5 mIoU, 45 fps (95 fps with TensorRT) on a GTX 1080. — [Frontiers in Electronics 2022](https://www.frontiersin.org/journals/electronics/articles/10.3389/felec.2021.790081/full)

### Inferences
- For Strider, a LytNet-style output is the most directly useful shape: a crosswalk midline as two image points, or a segmentation mask followed by a line fit. Combined with the camera's known tilt (Strider already estimates collar-camera tilt) and walker height, a midline can be projected to the ground plane exactly as Crosswatch does with gravity. That yields bearing in degrees and lateral offset in meters.
- Generic YOLO box detection of a "crosswalk" class gives presence but not heading. Segmentation or keypoints are needed for alignment.
- About 6 degrees of angle error (LytNet) is smaller than typical IMU heading drift over a crossing, but similar to the alignment tolerance used by Son & Weiland (plus or minus 13 degrees). Vision is therefore precise enough to set a reference.

### Gaps
- No modern (2023–2026) paper found that reports lateral offset in meters from a chest-worn camera, with error statistics.
- The YOLO and segmentation numbers above come from self-reported abstracts and snippets. Hardware and test splits differ, so they are not comparable with each other.

## 2. Estimating lateral offset and heading from a body/chest camera: accuracy and fps

### Takeaway
Only two systems found report explicit inside, left or right status, or heading thresholds: Crosswatch (classical, about 3 fps) and Son & Weiland (RGB-D plus SLAM on a prior map). Both were tested with only 2–3 blind users. No study reports continuous offset error in centimeters for a body-worn camera.

### Cited Findings
- **Crosswatch two-stripe zone classification:**
  - Method: the user's feet are taken as the ground point directly below the camera and compared with the x-positions of the two stripes, giving inside, left or right. Stripes are about 0.3 m wide and at least 1.3 m apart. Speech fires when two or more tones occur within 5 consecutive frames. — [PMC2964893](https://pmc.ncbi.nlm.nih.gov/articles/PMC2964893)
  - Results: two blind subjects, 8 trials each, all correct (p = 1.5e-4). Two borderline trials flickered between zones. — [PMC2964893](https://pmc.ncbi.nlm.nih.gov/articles/PMC2964893)
- **Son & Weiland 2022, Frontiers in Electronics:**
  - Hardware: RealSense D435i RGB-D on a headband, BNO055 IMU, Jetson Xavier AGX in a bag, about 5.5 lb in total.
  - Alignment: heading comes from the segmented crosswalk end edges. Within plus or minus 13 degrees the user hears "stay"; otherwise "rotate". A path deviation of more than about 18 degrees (distance-dependent), or leaving the stripes, triggers "veer left/right".
  - Global pose: success (within 80 cm) in 83 of 85 trials, about 98%.
  - Latency: segmentation 0.09 s, SLAM 0.07 s, global pose 3.67 s, verbal cue 1.5 s.
  - Users: three legally blind users succeeded in 18 of 20 trials.
  - Failures: wrong initial alignment in 3–5 trials per user; one user turned the wrong way on a "veer left" cue.
  - Source: [Frontiers 10.3389/felec.2021.790081](https://www.frontiersin.org/journals/electronics/articles/10.3389/felec.2021.790081/full)
- **Earlier smart-glasses version (ODG R7):** A 30 degree camera field of view made it hard for blind users to keep the signal in view. Two blind participants. — [Frontiers 2022](https://www.frontiersin.org/journals/electronics/articles/10.3389/felec.2021.790081/full)
- **CMU "Crosswalk Guidance System for the Blind":** Smart glasses with a monocular camera and IMU in a visual-inertial odometry filter, using detected crosswalk features as landmarks. Reported successful guidance with visually impaired testers. The full text was blocked (403), so no numbers. **[snippet only]** — [CMU RI](https://www.ri.cmu.edu/publications/crosswalk-guidance-system-for-the-blind), [ResearchGate](https://www.researchgate.net/publication/343943163_Crosswalk_Guidance_System_for_the_Blind)

### Inferences
- The verbal-cue latency of 1.5 s in Son & Weiland is a large part of the end-to-end delay. Short tones or haptics would cut cue latency, which matches the problem Strider saw (the user was already off the crosswalk before the cue).
- At a walking speed of about 1.2–1.4 m/s, a 3.67 s global pose time means about 5 m of travel. A heavy global localization step only works at the curb, before crossing. During the crossing, fast relative tracking is needed (SLAM, VIO or IMU).
- A chest camera (Strider) is better placed than a head camera for this: its heading follows the torso and walking direction, not head turns. This is an inference; no paper compared mounting positions directly.

### Gaps
- No published offset or heading RMS error for a chest or collar camera.
- No VGA, ESP32-class numbers found. The fps values above are from phones, Jetsons or desktop GPUs.

## 3. Non-zebra crosswalks (two parallel lines, unmarked)

### Takeaway
Two-stripe crosswalks are handled by Crosswatch's ground-plane stripe-pair detection, but they are noticeably harder: narrow field of view, occlusion and worn paint all hurt. For unmarked crossings, the systems found rely on prior maps or GIS, not on-the-fly vision.

### Cited Findings
- Two-stripe crosswalks are less visible than zebras because only the borders are marked. With a narrow field of view, both stripes are often not in frame unless the camera is already well aligned. Missing paint patches are not handled well. — [PMC2964893](https://pmc.ncbi.nlm.nih.gov/articles/PMC2964893)
- Son & Weiland use a LiDAR-built prior map with semantic labels (crosswalks, tactile plates) plus particle-filter matching of segmentation output, so they do not depend on paint pattern alone. — [Frontiers 2022](https://www.frontiersin.org/journals/electronics/articles/10.3389/felec.2021.790081/full)
- Coughlan's group localizes at intersections using "intersection templates" (crosswalk stripe segmentations derived from satellite imagery), later extended with IMU data. **[snippet only]** — [PMC4293520](https://pmc.ncbi.nlm.nih.gov/articles/PMC4293520), [SKI CRV 2014 PDF (fetch failed, HTTP 522)](https://www.ski.org/wp-content/uploads/2025/01/crv2014-crosswatch_compressed.pdf)
- Glide (Glidance) "aims for the opposite curb cut" during a crossing. This suggests curb-cut targeting with stereo depth rather than paint, but it is marketing copy and unverified. — [Glidance product page](https://www.glidance.io/product)

### Inferences
- For unmarked crossings, a practical Strider approach is to take the heading at the curb from the map or route (OSM crossing way bearing) or from the curb edge or curb-cut geometry, then track it with the IMU. Vision of paint is not available there.

### Gaps
- No evaluated vision method for unmarked crossings was found.

## 4. Pedestrian traffic light (walk/don't walk) detection

### Takeaway
The main open dataset with crossing geometry is ImVisible/PTL (Shanghai, 5 classes, 96% accuracy with LytNetV2). Others are Ampel-Pilot (Germany) and a Mendeley PTL set. Accuracy at night is largely unreported or is described as worse.

### Cited Findings
- **LytNetV2:** 96% classification accuracy at 16.34 fps. — [arXiv 1909.09598](https://arxiv.org/abs/1909.09598)
- **Ampel-Pilot:** Open-source iOS app plus a German pedestrian-light dataset. The README says results are less accurate at night. — [Ampel-Pilot](https://www.github.com/patVlnta/Ampel-Pilot), [dataset](https://github.com/patVlnta/Ampel-Pilot-Dataset)
- **Mendeley "Dataset for Pedestrian Traffic Lights detection"** — [Mendeley Data](https://data.mendeley.com/datasets/9tm59d3nsn)
- **Cross-Assist (YOLOv2-Tiny, 2024):** red 89.52%, green 89.1%. **[snippet only]** — [DergiPark](https://dergipark.org.tr/en/download/article-file/3772089)
- **Technion SIPL 2024:** Faster R-CNN and YOLO trained on daytime images only. **[snippet only]** — [SIPL PDF](https://sipl.ece.technion.ac.il/wp-content/uploads/2024/06/Pedestrian-Traffic-Light-Detection.pdf)
- **2025 AAAI symposium paper:** A smartphone system using two lightweight YOLOv11 models (signal plus crosswalk). The fetch failed, so no numbers. **[snippet only]** — [AAAI preprint](https://summer-symposia-proceedings.aaai.org/preprints/pdfs/1381.pdf)
- **Son & Weiland signal CNN:** 85 of 85 correct in field trials. — [Frontiers 2022](https://www.frontiersin.org/journals/electronics/articles/10.3389/felec.2021.790081/full)

### Inferences
- Because Strider already runs YOLO, a pedestrian-signal class can share the same pipeline. However, a chest camera pointing down toward the ground (for crosswalk paint) and a signal head across the street need different framing. A field of view or tilt conflict is likely at VGA resolution.

### Gaps
- No reliable night or rain accuracy numbers were found for any pedestrian-signal detector.

## 5. Fusing vision with the IMU (vision reference at the curb, IMU tracking during the crossing)

### Takeaway
Published hybrids exist, but they use full SLAM or VIO, not a simple vision-at-curb then IMU-during-crossing scheme. No paper was found that evaluates that lightweight pattern head-to-head against IMU-only veer detection.

### Cited Findings
- **Son & Weiland:** A global pose from the prior map plus segmentation at the start, then ORB-SLAM2 relative tracking with a BNO055 IMU on board. When a passing car covered much of the view, SLAM lost tracking. Relative drift over long distances can give wrong feedback. — [Frontiers 2022](https://www.frontiersin.org/journals/electronics/articles/10.3389/felec.2021.790081/full)
- **CMU Crosswalk Guidance System:** Monocular camera plus IMU in a VIO filter, with crosswalk landmarks. **[snippet only]** — [CMU RI](https://www.ri.cmu.edu/publications/crosswalk-guidance-system-for-the-blind)
- **Coughlan's group:**
  - Intersection templates from satellite imagery, later extended with IMU. **[snippet only]** — [PMC4293520](https://pmc.ncbi.nlm.nih.gov/articles/PMC4293520)
  - Indoor VIO plus sign detection and map constraints (Fusco, Cheraghi, Neat, Coughlan, 2020). **[snippet only]** — [PMC7643919](https://pmc.ncbi.nlm.nih.gov/articles/PMC7643919)
- **GPS and IMU error-state EKF for blind navigation (arXiv 2501.15819, January 2025):** About 28.37% relative error, no camera. **[snippet only]** — [arXiv 2501.15819](https://arxiv.org/pdf/2501.15819)
- **BlindWays (arXiv 2412.05277, December 2024):** Blind pedestrians approaching and using crosswalks, recorded with IMU motion capture plus egocentric video. A possible data source, not a veer system. **[snippet only]** — [arXiv 2412.05277](https://arxiv.org/pdf/2412.05277)
- **VIABench (arXiv 2607.14660):** A video benchmark collected from blind individuals, with crosswalk-alignment and direction-deviation tasks. **[snippet only; not verified]** — [arXiv 2607.14660](https://arxiv.org/pdf/2607.14660)

### Inferences
- A suitable lightweight design for Strider:
  1. At the curb, vision estimates the crosswalk bearing relative to the camera and converts it to world heading using the phone or camera yaw.
  2. During the crossing, IMU yaw-rate integration tracks drift over about 10–20 s, which is short enough that gyro drift is small.
  3. Whenever stripes are visible, vision re-measures lateral offset and resets the estimate.
  4. Lateral offset is the integral of heading error times distance walked. The IMU-only system cues late because heading error has to build up before the threshold trips, and lateral offset lags even further. Vision measures offset directly.
- Keep the camera-to-torso yaw fixed (chest mount). If heading comes from a phone in a pocket, its yaw relative to the camera is unknown and changes. Fuse the camera's own IMU, or compute the IMU heading on the camera board.

### Gaps
- No published comparison of IMU-only versus vision-plus-IMU veer-cue latency was found.

## 6. Existing products and apps

### Takeaway
Only Glide (Glidance) claims crosswalk alignment and in-crossing veer prevention. Oko does pedestrian-signal state but not alignment. Apple Magnifier explicitly disclaims navigation use. No independent accuracy data exists for any of these.

### Cited Findings
- **Glide (Glidance):**
  - Claims: recognizes crosswalks, brakes before the curb (the user decides when to cross), keeps the user walking straight, and announces arrival. Sight Tech Global describes it as tracking crosswalk lines and keeping the user between them. — [Glidance product](https://www.glidance.io/product), [glidance.io](https://www.glidance.io/), [Sight Tech Global](https://sighttechglobal.com/session/spotlight-glidance/)
  - Sensors: dual IR-enhanced stereo depth cameras in the handle, vision to about 50 ft. No IMU is mentioned. — [Glidance product](https://www.glidance.io/product)
  - Price: $1,499 early preorder (sold out) plus $30 per month connectivity. Orders are closed and there is a waitlist. — [Glidance product](https://www.glidance.io/product)
  - Status: a July 2026 user review notes the FAQ still describes Glide as in development and testing. — [eventhoughimblind.com](https://eventhoughimblind.com/2026/07/18/trying-glide-first-time-ai-mobility-confidence/)
  - No independent veer data.
- **Oko (AYES):**
  - Function: the phone camera detects pedestrian-signal phases and gives audio and haptic feedback. — [App Store](https://apps.apple.com/us/app/ayes-oko/id1583614988)
  - NFB reviewer: lining the phone up to detect the signal was hard, but once aligned it reported changes fine. The company reportedly says to use it only in daylight. **[snippet only; NFB page returned 403]** — [NFB](https://nfb.org/node/15396)
  - Developer (AppleVis, 2021): trained to look only at pedestrian lights. — [AppleVis](https://www.applevis.com/comment/130940)
  - No published error rates.
  - No evidence found of in-crossing veer guidance.
- **Apple Magnifier (Detection Mode, Point and Speak, Live Recognition):**
  - Detects people, doors and furniture, and describes scenes. Apple says not to rely on it for navigation or in high-risk situations. — [Apple Support](https://support.apple.com/en-mn/guide/iphone/iph32deb9296/ios)
  - Updated Live Recognition (May 2026) lets users ask questions about the camera view. — [TechCrunch 2026-05-19](https://techcrunch.com/2026/05/19/apple-announces-apple-intelligence-powered-accessibility-feature-updates/)
  - No crosswalk feature found.
- **Seeing AI:** No crosswalk-specific feature found. A 2024 paper characterizes it as detecting a fixed set of predefined objects. Door detection is mentioned only in a low-authority blog. — [arXiv 2407.16777](https://arxiv.org/html/2407.16777v1), [yourtechvision](https://yourtechvision.com/2026/01/30/indoor-navigation-for-blind-people-seeing-ai-app/)
- **Biped:** A shoulder-worn camera harness (CES 2022) that warns of obstacles through headphones and supplements the cane. No crosswalk-specific testing found. — [New Atlas](https://newatlas.com/wearables/biped-collision-avoidance-blind/?amp=true), [Ophthalmology Times](https://ophthalmologytimes.com/view/biped-unveils-smart-harness-to-help-visually-impaired-people-avoid-obstacles-while-walking)
- **StreetNav (Columbia, UIST 2024):** Uses fixed street cameras instead of a wearable. Its study reported more precise guidance and reduced veering. — [arXiv 2310.00491](https://arxiv.org/html/2310.00491v2), [UIST PDF](https://wimnet.ee.columbia.edu/wp-content/uploads/2024/11/StreetNav_Outdoor_Navigation_for_Blind_Pedestrians_UIST2024.pdf)
- **Google StreetReaderAI:** Makes Street View accessible through multimodal AI. A research project, not live crossing guidance. — [Google Research blog](https://research.google/blog/streetreaderai-towards-making-street-view-accessible-via-context-aware-multimodal-ai/)
- **Guardian Angel (arXiv 2206.09570):** Stripe-based direction guidance is listed only as future work. — [arXiv 2206.09570](https://arxiv.org/pdf/2206.09570)

### Inferences
- The market gap that Strider could fill is affordable, wearable, in-crossing lateral guidance. Today that is claimed only by a $1,499 robotic device (Glide) that is not yet generally shipping.

### Gaps
- Not covered: .lumen glasses, VoiceVista, BlindSquare, Microsoft Soundscape and NaviLens. These are GPS or beacon based as far as I know, but that is from memory and was not verified here. I did not search for them in enough depth.

## 7. Failure modes

### Takeaway
Failure modes documented across systems:
- occlusion by cars and people
- narrow field of view (both stripes not visible)
- worn or missing paint
- frame-to-frame flicker near zone boundaries
- night and low light (signal apps advise daylight only)
- SLAM loss when a vehicle fills the view

Camera tilt is handled by gravity-based ground-plane projection.

### Cited Findings
- Crosswatch: individual frames are misread (hence multi-frame consensus), cars and pedestrians block stripes, the narrow field of view misses one stripe, missing paint patches are not handled, and two borderline trials flickered. — [PMC2964893](https://pmc.ncbi.nlm.nih.gov/articles/PMC2964893)
- Son & Weiland: SLAM tracking was lost when a passing car blocked the view, relative drift builds up, moving obstacles are not modeled, a user responded to a cue in the wrong direction (noisy outdoor setting), and initial alignment was frequently wrong. — [Frontiers 2022](https://www.frontiersin.org/journals/electronics/articles/10.3389/felec.2021.790081/full)
- Night and low light:
  - Oko is reportedly daylight-only. **[snippet only]** — [NFB](https://nfb.org/node/15396)
  - Ampel-Pilot is less accurate at night. — [Ampel-Pilot](https://www.github.com/patVlnta/Ampel-Pilot)
  - A thermal-camera YOLO approach (arXiv 2505.08568, 2025) was motivated by RGB failure in low light. — [arXiv 2505.08568](https://arxiv.org/abs/2505.08568)
- Camera tilt: Crosswatch uses the accelerometer's gravity vector to place the horizon and ground plane, which compensates for tilt. — [PMC2964893](https://pmc.ncbi.nlm.nih.gov/articles/PMC2964893)

### Inferences
- Because Strider already estimates collar-camera tilt, it can reuse the Crosswatch ground-plane projection. Hysteresis or multi-frame voting (Crosswatch used 2 of 5 frames) is needed to avoid flicker at about 10 fps.

### Gaps
- No quantitative rain or wet-road results were found for crosswalk detection.
- No worn-paint benchmark was found.
