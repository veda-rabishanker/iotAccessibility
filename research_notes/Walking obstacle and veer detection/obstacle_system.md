# System and hardware architecture for real-time obstacle detection (Strider)

Scope: where to run the models, which sensors to use, and how to deliver warnings, for a walking obstacle detector worn by a blind pedestrian. Project baseline: an ESP32-CAM (OV2640, VGA, about 10 fps MJPEG) streams over an iPhone hotspot to a laptop in a backpack. The laptop runs YOLOE-26n, Depth Anything and YOLOE-26m on its CPU. The CPU sat at 100% on battery, and one real walk produced 0 obstacles. The goal is to run on the phone. Research date: 2026-12-01. Fewer than 20 tool calls were used, so several areas below are thin and are marked as gaps.

## 1. On-device inference on iPhone (Core ML / Neural Engine, own camera and LiDAR) and what existing apps do

### Takeaway
A recent iPhone with the Neural Engine runs YOLO26n/s/m in about 5 to 12 ms per image and Depth Anything V2 Small in about 26 to 39 ms. That is enough for detection at 30 fps or more plus depth at 10 fps or more, all on the phone, and it is far faster than the backpack laptop's CPU. On Pro models, the LiDAR and ARKit depth give measured metric distance (errors of about 2.5 cm at 2 to 3 m) out to about 5 m. Apple's own Detection Mode in Magnifier is built on exactly this mix of camera, LiDAR and on-device ML.

### Cited Findings
- **YOLO26 on iPhone 17 Pro (A19, iOS 26.6), official INT8 Core ML models, `nms=False`, single image at 640:** YOLO26n takes 9.7 ms on CPU only and 4.7 ms on CPU plus Neural Engine. YOLO26s takes 19.5 ms and 10.5 ms. YOLO26m takes 46.7 ms and 11.8 ms. — [Ultralytics Core ML integration docs](https://docs.ultralytics.com/integrations/coreml)
- **Precision matters on the Neural Engine:** YOLO26n at FP32 takes about 14.4 to 14.7 ms on CPU plus NE (barely faster than CPU). At FP16 or INT8 it takes 4.2 to 5.0 ms. So the model must be exported at FP16 or INT8 to use the Neural Engine. — [Ultralytics Core ML docs](https://docs.ultralytics.com/integrations/coreml)
- **Model load times on CPU plus NE:** about 0.9 s for n, 1.3 s for s and 1.8 s for m. The docs did not measure a live camera pipeline; they say capture and display add time on top. — [Ultralytics Core ML docs](https://docs.ultralytics.com/integrations/coreml)
- **Live camera figures for YOLO26n on iPhone 17 Pro (unverified):** one search summary reported 3.8 ms for a single image and 11.3 ms per frame during continuous live camera use. I could not confirm these on the fetched docs page, so treat them as unverified. — [Ultralytics Core ML docs (search snippet)](https://docs.ultralytics.com/integrations/coreml)
- **YOLO11 exported to Core ML:** a case study reports a rise from 21 FPS (PyTorch on the device) to 85 FPS. The device and precision are not stated. — [Roboflow, best iOS object detection models](https://blog.roboflow.com/best-ios-object-detection-models/)
- **Depth Anything V2 Small on Core ML, F16, Neural Engine dominant:** 31.1 ms on iPhone 12 Pro Max (iOS 18.0) and 33.9 ms on iPhone 15 Pro Max (iOS 17.4). The F16 file is 49.8 MB against 99.2 MB for F32, with abs-rel error of 0.0089 against 0.0072. — [Apple's model card on Hugging Face](https://huggingface.co/apple/coreml-depth-anything-v2-small)
- **Apple's models page gives other figures:** 34.32 ms on iPhone 16 Pro (iOS 18.3), 39 ms on iPhone 15 Pro Max (iOS 17.6), and a "Small F16" row of 26.21 ms on iPhone 16 Pro. — [Apple Core ML models](https://developer.apple.com/machine-learning/models/)
- **LiDAR and ARKit distance accuracy on iPhone:** at the image center, the LiDAR-based ARKit approaches had average errors under ±2.5 cm at 2 to 3 m. A CoreML (ML-based) approach erred by ±5.2 to 6.2 cm. — [PMC10939328](https://pmc.ncbi.nlm.nih.gov/articles/PMC10939328)
- **LiDAR range:** the scanner reaches up to about 5 m (16 ft), per press coverage. Apple's People Detection came out of ARKit people occlusion plus LiDAR on the iPhone 12 Pro. It needs a usable wide-camera image, so it fails in pitch darkness. — [TechCrunch 2020](https://techcrunch.com/2020/10/30/iphones-can-now-tell-blind-users-where-and-how-far-away-people-are/)
- **Apple Magnifier Detection Mode (People, Door and related detection)** combines the camera, the LiDAR Scanner and on-device machine learning. Door Detection needs an iPhone 12 Pro or a later Pro model, on iOS 16 or later. Apple warns not to use it for navigation where you could be harmed. — [Apple iPad User Guide, Door Detection](https://support.apple.com/guide/ipad/detect-doors-around-you-ipada6aa0d75/16.0/ipados); [Apple Magnifier support](https://support.apple.com/HT209517)
- **ARKit plus a 2D detector for blind and low-vision users:** one research system pairs ARKit obstacle detection with pre-trained 2D object detectors. The authors report only preliminary tests in a small house, where large obstacles were detected reliably. — [NSF PAR 10346705](https://par.nsf.gov/servlets/purl/10346705)
- **App Store LiDAR "obstacle detector" apps** (for example White Cane) claim up to 5 m with centimetre accuracy. These are developer claims with no independent test. — [App Store, White Cane](https://apps.apple.com/app/id6461118479); [AppleVis, Obstacle Detector](https://www.applevis.com/apps/ios/navigation/obstacle-detector-professional)
- **Biped (CES 2022):** a shoulder harness with 3D infrared cameras covering a 170° field of view. It weighs under 900 to 950 g (sources disagree), claims more than 6 hours of battery, and is meant to be used with a white cane. It warns through spatial sound, so an obstacle on the left is heard in the left ear. — [New Atlas](https://newatlas.com/wearables/biped-collision-avoidance-blind); [Dezeen](https://www.dezeen.com/2022/01/14/biped-smart-harness-visually-impaired-obstacles-ces-2022/)
- **NOA, Biped's successor (per a 2024 forum post, less authoritative):** spatial audio through bone-conduction headphones. — [AppleVis thread](https://applevis.com/comment/171388)
- **.lumen glasses:** six cameras, and the company says they compute "100 times a second" where you can safely walk. They give haptic guidance and use a dedicated compute module in the headset (a RealSense case study). Price and availability conflict across sources: one aggregator lists $9,999 and May 2026, which I could not confirm. — [dotLumen](https://www.dotlumen.com/glasses); [3DS blog](https://blog.3ds.com/topics/company-news/meet-the-startup-making-guide-glasses-for-the-visually-impaired/); [TrendHunter](https://www.trendhunter.com/trends/lumen-glasses)
- **Glide (Glidance):** a wheeled base of about 9 by 9 inches with sensors in the handle. In 2025 it was reported to be about a year from shipping. — [arXiv 2301.02336](https://arxiv.org/pdf/2301.02336); [TechCrunch, CES 2025](https://techcrunch.com/2025/01/10/these-startups-are-making-smarter-canes-for-people-with-visual-impairments)

### Inferences
- Measured on the iPhone 17 Pro, YOLO26n plus Depth Anything V2 Small on the Neural Engine comes to about 5 + 30 ≈ 35 ms per frame. Running depth on every second or third frame leaves plenty of headroom. That alone is several times the throughput of the laptop CPU today. Moving inference onto the phone is the most direct fix for the 100% laptop CPU.
- On a Pro iPhone, ARKit's LiDAR depth (`sceneDepth`) can replace monocular Depth Anything within about 5 m. It is metric, needs no ML and does not depend on the camera's tilt. That is the range that matters for collision warnings (see section 4).
- The trade-off is the camera position. Using the iPhone's own camera means the phone is worn on a chest harness or lanyard, and the external ESP32 is gone. Keeping the ESP32 means the phone decodes MJPEG frames and runs Core ML on them. That works without ARKit (no LiDAR fusion), and Wi-Fi jitter adds latency.
- With Expo, Core ML or the Vision framework requires a custom native module and a development build. Expo Go does not have it. Options include react-native-vision-camera with frame processors, or a local Expo module. This is not covered by this research and needs checking against the Expo SDK 58 docs.

### Gaps
- No published Core ML latency for YOLOE (open-vocabulary) variants. YOLOE's text or prompt embeddings may need to be fixed ("baked in") at export. Unverified.
- No live-pipeline (camera to result) fps for an iPhone running both detection and depth at the same time, and no measurements of thermal throttling over a 30-minute walk.
- No independent tests of Seeing AI, Envision or Oko for walking obstacle detection (Oko is a crossing-signal app). I found no reliable technical specs for them.
- Glide's sensors are not documented.

## 2. Edge alternatives to a backpack laptop

### Takeaway
If the phone cannot be used, a Raspberry Pi 5 with the AI HAT+ (Hailo-8L) or an OAK-D Lite are the realistic wearable options. Their reported power draw is about 4.5 W (OAK-D Lite) and 6 to 11 W (Pi with Hailo), and they reach tens of fps for YOLOv8-class models, but the published numbers are inconsistent. A Jetson Orin Nano is faster (about 4 to 5 ms for YOLOv8n/YOLO11n with TensorRT FP16) but draws 7 to 25 W. The ESP32-S3 cannot run YOLO at useful rates: a YOLO11n frame takes seconds.

### Cited Findings
- **Pi 5 with Hailo-8L power:** about 6.08 W average for the AI HAT+ (Hailo-8L), the lowest-power option in Sixfab's test, at 33 to 47 °C. A separate article reports the whole Pi 5 plus HAT at 8.5 W idle and 11.2 W under sustained 30 FPS YOLO load. — [Sixfab, DEEPX vs Hailo](https://sixfab.com/blog/raspberry-pi-5-ai-hat-benchmark-deepx-vs-hailo/); [SpecPicks 2026](https://specpicks.com/reviews/raspberry-pi-5-ai-hat-real-time-vision-projects-2026)
- **Pi 5 with Hailo fps:** a guide claims 60 to 80 FPS for YOLOv8s on the 13 TOPS Hailo-8L (unverified). Hailo's community reports 431 FPS for YOLOv8n at batch size 1 on a Pi 5 with the Hailo-8, which is probably accelerator-only throughput. Hailo notes the Pi 5 connects over a single PCIe lane, which limits performance. Sixfab measured only 19.6 FPS for YOLOv8l on the Hailo-8. — [Hailo community](https://community.hailo.ai/t/raspberry-pi-5-with-hailo-8l-benchmark/746); [Sixfab](https://sixfab.com/blog/raspberry-pi-5-ai-hat-benchmark-deepx-vs-hailo/)
- **Hailo setup in Seeed's benchmark:** YOLOv8s, INT8, 640×640, batch size 1. — [Seeed wiki](https://wiki.seeedstudio.com/benchmark_on_rpi5_and_cm4_running_yolov8s_with_rpi_ai_kit/)
- **Jetson Orin Nano Super:** power is configurable from 7 to 25 W. YOLOv8n with TensorRT FP16 runs at about 4.43 ms (about 225 FPS) in MAXN_SUPER. A forum user at 15 W saw YOLO11n FP16 inference of about 7 to 13 ms. — [Ultralytics blog](https://www.ultralytics.com/blog/ultralytics-yolo11-on-nvidia-jetson-orin-nano-super-fast-and-efficient); [hokwangchoi benchmarks](https://github.com/hokwangchoi/jetson-orin-nano-benchmarks); [NVIDIA forum](https://forums.developer.nvidia.com/t/expected-fps-for-yolox-s-tensorrt-engine-on-jetson-orin-nano-jetpack-6-2/329875)
- **OAK-D Lite:** stereo depth, ideal range 40 cm to 6 m on the spec sheet (other listings say 8 m), minimum Z about 20 to 35 cm, baseline 75 mm. Power is 0.6 W standby, about 4 W running the demo and 4.5 W maximum (up to 5 W in one listing). Luxonis breaks this down as 2.5 to 3 W base plus streaming, up to 1 W for AI and up to 0.5 W for stereo. On-device YOLO fps comes only from forum anecdotes (6 to 30 fps depending on the model). — [Luxonis OAK-D Lite docs](https://docs.luxonis.com/hardware/products/OAK-D%20Lite); [OAK-D Lite spec sheet](https://cdn.shopify.com/s/files/1/0630/8950/8583/files/OAK-D-Lite_Spec_Sheet.pdf); [Luxonis forum](https://discuss.luxonis.com/d/459/1)
- **ESP32-S3:** Espressif's workshop measured YOLO11n at about 26,000 ms per frame at 640×640 and about 7,698 ms at 320×320 (mAP50-95 0.370 and 0.276). On an ESP32-P4 the same model takes 0.55 to 2.5 s. Espressif's own tiny `espdet_pico` model claims more than 7 FPS on the S3 and more than 18 FPS on the P4 at 224×224, including pre- and post-processing. — [Espressif workshop, assignment 6](https://developer.espressif.com/workshops/edge-ai-with-esp32-s3/assignment-6/); [espressif/esp-detection](https://github.com/espressif/esp-detection)

### Inferences
- For Strider, the order of preference is: (1) the iPhone Neural Engine, at no extra hardware cost and already carried; (2) an OAK-D Lite on a chest mount, which gives stereo depth plus a neural network on the device at about 4.5 W, but needs a USB host (the phone or a Pi); (3) a Pi 5 with Hailo-8L at about 11 W. A Jetson is overkill for battery wear. The laptop is the worst option for power per frame.
- The ESP32 should stay a camera, or at most run a tiny `espdet_pico` class model as a "something is close" trigger. It cannot run YOLO.

### Gaps
- No controlled fps-per-watt figures for YOLO11n/YOLO26n on the Hailo-8L, or for YOLOE on any of these accelerators. Hailo and OAK need their own compilers (HEF, blob), and YOLOE support is unverified.
- No Coral Edge TPU figures were gathered. It is widely considered outdated for YOLOv8+ models (unverified).

## 3. Complementary sensors (ultrasonic, ToF/LiDAR modules, stereo) and fusion for head-level obstacles

### Takeaway
Cheap range sensors cover the camera's weakest case: a near obstacle at head height that the cane misses. An ST VL53L5CX gives an 8×8 grid of distances out to 4 m over a 45°×45° field (about 63 to 65° diagonal) at up to 60 Hz. WeWALK's upward ultrasonic sensor covers about 0.8 to 1.65 m, head to waist. Simple fusion uses the range sensor as the trigger ("something within X m in this cell") and the camera only to classify it or reject a false alarm.

### Cited Findings
- **VL53L5CX:** up to 4 m per zone, maximum 60 Hz, 4×4 (16 zones, the default) or 8×8 (64 zones) set in software. The field of view is given as 63° diagonal (user manual) or 45°×45° / 65° diagonal (ST campaign page). — [ST VL53L5CX](https://www.st.com/en/imaging-and-photonics-solutions/vl53l5cx.html); [ST campaign](https://st.com/content/st_com/en/campaigns/vl53l5cx-time-of-flight-sensor-multizone.html); [SparkFun datasheet](https://cdn.sparkfun.com/assets/6/e/3/0/6/vl53l5cx-datasheet.pdf)
- **WeWALK smart cane:** an ultrasonic sensor in the handle covers head to waist level, with a detection range of 80 to 165 cm. It cannot detect drop-offs (stairs, curbs, holes). Reviewers say it catches poles, branches and signs at head and shoulder height. — [WeWALK "Using WeWALK"](https://wewalk.io/en/?p=30292); [Smithsonian](https://www.smithsonianmag.com/innovation/smart-cane-helps-blind-people-navigate-180973279/)
- **Stereo (OAK-D Lite):** 40 cm to 6 to 8 m, as in section 2. — [Luxonis](https://docs.luxonis.com/hardware/products/OAK-D%20Lite)
- **MIT ALVU:** a sensor belt plus a haptic strap with vibrating motors around the upper abdomen, tested in 162 trials with 12 blind users. — [MIT CSAIL](https://www.csail.mit.edu/node/2823)
- **Augmented-cane range examples:** EyeCane detects within 2 m. A virtual EyeCane with 5 m range gave shorter paths and fewer collisions than a virtual white cane. — [search summary of PMC literature](https://pmc.ncbi.nlm.nih.gov/articles/PMC4975488)

### Inferences
- A practical add-on for Strider: a VL53L5CX (about $10 to $20, I²C) on the chest mount, tilted slightly upward, read by an ESP32-S3 at 15 to 60 Hz. Alert when any upper-row zone is under about 1.5 to 2 m. It works in the dark, does not depend on ML and covers head-level hazards, which cameras pointed down at the path miss. Sunlight affects the ToF's maximum range (check the datasheet's ambient-light table; not verified here).
- Fusion pattern: range sensor for "is there something" plus the camera for "what is it and is it on my path", which is the "Is it there or not" philosophy (section 6). With LiDAR on an iPhone Pro, the same fusion can run on the phone with no extra hardware.

### Gaps
- No outdoor (sunlight) maximum-range figure for the VL53L5CX/L8CX, and no TF-Luna specs gathered (single-point, often quoted at about 8 m; unverified here).
- No published head-level collision frequency statistics were retrieved (Manduchi and Kurniawan's survey exists, but the fetch failed).

## 4. Frame-rate and latency needs at walking speed (about 1.2 to 1.4 m/s)

### Takeaway
No standard exists. The design rule in the literature is to warn at least one comfortable stopping distance ahead, plus the user's reaction time, and not much further, because distant triggers cause false alarms. At 1.4 m/s with 1.5 s reaction time, that puts the warning range at about 2.5 to 4 m. A detection rate of 5 to 10 Hz with under 300 ms end-to-end latency is then sufficient; a high frame rate matters less than reliability.

### Cited Findings
- The minimum range needed is a comfortable stopping distance at normal walking speed; a greater range is desirable. — [National Academies, Electronic Travel Aids](https://www.nap.edu/read/1011/chapter/8)
- In a head-level obstacle sensor paper, whether to trigger depends on walking speed and expected reaction time. Its worked example uses 1 m/s and a 1.5 s reaction time. It warns that a much larger range may be counterproductive because of false alarms from far surfaces. — [Manduchi et al., Sensors 2010 (search summary; full text not fetched)](https://users.soe.ucsc.edu/~manduchi/papers/sensors2010.pdf)
- Extending preview range does not automatically speed walking. "The Cost of Knowing" (Skovfoged, Rasmussen, Kirsh, Knoche; PACM HCI 2022, 6 visually impaired and 10 blindfolded participants) found that augmented-cane alerts slowed walking. The authors attribute this to the cognitive load of unnecessary and complex alerts, and the alerts did not reduce collisions. — [AAU publication page](https://vbn.aau.dk/en/publications/the-cost-of-knowing-how-obstacle-alerts-reduce-walking-speeds-of-); [DOI 10.1145/3546727](https://api.crossref.org/works/10.1145%2F3546727)
- A Wearable Virtual Cane Network raised obstacle-course walking speed by 23% over the white cane, while an ultrasonic electronic cane was significantly slower than a traditional cane. — [PubMed 26334037](https://pubmed.ncbi.nlm.nih.gov/26334037/); [Springer UAIS 2020](https://link.springer.com/article/10.1007/s10209-020-00712-z)
- Mass Eye and Ear randomized home-use trial (JAMA Ophthalmology, 22 July 2021, 31 blind and low-vision adults using a long cane and/or a guide dog). A wearable camera with a processing unit judged collision risk from the relative motion of objects and vibrated to warn. It cut collisions by 37% against mobility aids alone, per the press release. — [Mass Eye and Ear press release](https://masseyeandear.org/news/press-releases/2021/07/wearable-devices-can-reduce-collision-risk-in-blind-and-visually-impaired-people); [ScienceDaily](https://www.sciencedaily.com/releases/2021/07/210722112958.htm)

### Inferences (calculation, not cited)
- At 1.4 m/s: 1.5 s reaction = 2.1 m, plus about 0.5 m to stop, plus pipeline latency (0.3 s ≈ 0.4 m) gives about 3 m. A useful alert zone is therefore about 1 to 3.5 m. Things beyond 4 to 5 m should not alert. This also fits LiDAR (5 m) and VL53L5CX (4 m) ranges.
- At 10 fps the walker moves 0.14 m between frames. Requiring 2 to 3 consecutive confirmations (to suppress flicker) costs 0.2 to 0.3 s, which is acceptable. 5 Hz is the practical minimum; 10 to 15 Hz detection with depth at 3 to 5 Hz is plenty.
- The Mass Eye and Ear result suggests a time-to-collision cue from relative motion can be more useful than class labels. Strider can derive one from depth change over frames.

### Gaps
- No formal standard (ISO or other) for ETA range or latency was found.
- The full numeric results of "The Cost of Knowing" (the PDF fetch returned 403) and the details of Manduchi's model (certificate error) were not retrieved.

## 5. Camera mounting (chest, head, cane), tilt, motion blur and stabilization

### Takeaway
A chest mount is the most stable placement, with less motion blur than a head mount. A head mount follows gaze but misses low cues. A cane mount sees curbs and ground hazards best but has the worst blur and tracking instability. For Strider, a fixed, slightly downward-tilted chest mount is the right default, and a hand-held or unmounted camera (the current state) is a likely contributor to the 0-detections walk.

### Cited Findings
- In a 30-participant lifelogging study, chest-worn cameras were more stable, had less motion blur and gave better image-processing feature detection than head-worn ones. Head-worn cameras captured more social cues such as faces. — [Wolf et al., MUM 2015](https://unibw.de/usable-security-and-privacy/publikationen/pdf/wolf2015mum-1.pdf)
- In a head- versus cane-camera study with blind users (arXiv 2025), head-mounted cameras were stable but incomplete and could miss low cues such as a doorframe. The low cane vantage suits curbs and low obstacles but is prone to motion blur and SLAM instability, driven mainly by the cane's motion rather than its low height. — [arXiv 2504.19345](https://arxiv.org/html/2504.19345v1)
- The Mass Eye and Ear collision device used a strap-mounted camera; I could not confirm a chest position. A related description mentions a chest-mounted wide-angle camera with two Bluetooth wristbands. — [Mass Eye and Ear](https://masseyeandear.org/news/press-releases/2021/07/wearable-devices-can-reduce-collision-risk-in-blind-and-visually-impaired-people); [Laser Focus World](https://laserfocusworld.com/detectors-imaging/article/14210720/wearable-device-aims-to-keep-visually-impaired-safer)
- A 2026 OCR study across head, shoulder and handheld mounts found accuracy fell as walking speed rose. — [arXiv 2602.02223](https://arxiv.org/pdf/2602.02223)
- Biped is worn on the shoulders as a harness, and .lumen on the head, which shows both placements are used commercially. — [New Atlas](https://newatlas.com/wearables/biped-collision-avoidance-blind); [dotLumen](https://www.dotlumen.com/glasses)

### Inferences
- The OV2640 rolling shutter at about 10 fps, in light below daylight, will blur during the walking gait. A rigid chest mount, a shorter exposure (higher gain) and a wider-FOV lens help. On an iPhone, the system camera's stabilization and exposure control are far better.
- A fixed mount makes ground-plane and tilt estimation consistent. Strider's existing tilt estimator becomes much more reliable when the camera is not hand-held.

### Gaps
- No study directly compares chest and head mounts for obstacle detection with blind walkers.
- No quantitative blur numbers for the OV2640 while walking.

## 6. Warning delivery (audio, spatial, bone conduction or haptic), alert fatigue and user preference

### Takeaway
Blind cane users tend to prefer haptic feedback for short-range obstacle warnings, and audio costs more cognitive load. Spatial audio through bone-conduction headphones (Biped and NOA) keeps the ears free and conveys direction. The strongest design principle is to send fewer, simpler alerts: extra or detailed alerts slow walking without reducing collisions.

### Cited Findings
- In an ICCHP 2014 study (Martinez et al.), blind participants strongly preferred haptic over audio feedback for short-range navigation, likely because cane users already rely on touch for short-range information. Sighted participants slightly preferred audio. The same group's NASA-TLX analysis reported that auditory feedback produced a 22-fold higher cognitive load than haptic feedback for white cane users. — [KIT, ICCHP 2014 TLX paper](https://cvhci.iar.kit.edu/~dkoester/publications/martinezICCHP2014tlx.pdf); [Springer](https://link.springer.com/10.1007/978-3-319-08599-9_20)
- A 2024 VR study (JMIR Rehabilitation, 72 participants with simulated impairment) found that haptic feedback significantly reduced collisions while audio improved trajectory smoothness. The authors recommend combining them. — [JMIR Rehab 2024;e55776](https://rehab.jmir.org/2024/1/e55776)
- In interviews for a Kinect-based aid, blind participants preferred combined audio and haptic feedback. — [UMD thesis](https://drum.lib.umd.edu/bitstream/1903/16764/1/NAVIGATE%20Final%20Thesis.pdf)
- A 2025 BuzzClip and NOA comparison notes that frequent alerts demand constant processing and can cause mental fatigue. — [medRxiv 2025](https://www.medrxiv.org/content/10.1101/2025.02.20.25322389.full.pdf)
- "Is it There or Not": the same Aalborg group argues augmented canes need not give detailed feedback about obstacles; presence is enough. — [AAU PDF](https://vbn.aau.dk/files/493575729/_Is_it_There_or_Not_Why_Augmented_White_Canes_Do_Not_Need_to_Provide_Detailed_Feedback_about_Obstacles.pdf)
- "The Cost of Knowing": extra alerts slowed walking without reducing collisions, so keep the cognitive load minimal. — [AAU](https://vbn.aau.dk/en/publications/the-cost-of-knowing-how-obstacle-alerts-reduce-walking-speeds-of-)
- Biped uses spatial sound (left obstacle heard in the left ear). NOA uses bone-conduction spatial audio. — [New Atlas](https://newatlas.com/wearables/biped-collision-avoidance-blind); [AppleVis](https://applevis.com/comment/171388)
- In a rehabilitation trial, the Mass Eye and Ear device used vibration and cut collisions by 37%. — [Mass Eye and Ear](https://masseyeandear.org/news/press-releases/2021/07/wearable-devices-can-reduce-collision-risk-in-blind-and-visually-impaired-people)

### Inferences
- For Strider: use iPhone haptics (Core Haptics, or a wrist device or watch) for imminent obstacles in the path, with intensity or pulse rate scaled to distance. Use short spatial earcons or speech only for rarer, information-rich events (for example "bench ahead, left" from the map). Speech should never be the primary collision alert.
- Suppress alerts aggressively: only obstacles in the walking corridor (about ±0.5 m of the heading line) within about 3 m, with hysteresis and a per-object cooldown.

### Gaps
- The haptic-preference evidence with real blind participants is small and old (2014). Recent controlled studies used sighted or simulated participants.
- No user study found on phone-in-pocket haptics against wrist haptics for this use.

## 7. Practical CPU budgeting (frame skipping, lower-rate depth, ONNX Runtime/OpenVINO, INT8)

### Takeaway
On an Intel laptop CPU, exporting to OpenVINO alone roughly halves PyTorch latency. INT8 helps the larger model most: Ultralytics cites YOLO26m falling from 192 ms in PyTorch to 36 ms with OpenVINO INT8 on a Core Ultra laptop CPU. INT8 gives about 1.2× for n and 2.9× for m at a cost of 1.2 to 1.7 mAP. Running the m model and depth at a fraction of the detection rate is the other big lever.

### Cited Findings
- OpenVINO FP32 roughly halves PyTorch latency on an Intel CPU. INT8 gains grow with model size: about 1.2× for n and 2.9× for m, for 1.2 to 1.7 mAP points (Core Ultra 7 155H). INT8 is "rarely worth the accuracy" on n. — [Ultralytics Academy, OpenVINO on CPU](https://academy.ultralytics.com/courses/yolo-in-production/openvino-on-cpu)
- YOLO26m: 192 ms in PyTorch against 36 ms with OpenVINO INT8 on a laptop Core Ultra CPU. — [Ultralytics Academy](https://academy.ultralytics.com/courses/yolo-in-production/openvino-on-cpu)
- For batch-1, real-time use, the OpenVINO `LATENCY` performance hint suits; `THROUGHPUT` suits batch work. — [Ultralytics, OpenVINO latency vs throughput](https://docs.ultralytics.com/guides/optimizing-openvino-latency-vs-throughput-modes)
- Quantization with accuracy control for YOLO11 is documented by OpenVINO (NNCF). — [OpenVINO notebook](https://docs.openvino.ai/2025/notebooks/yolov11-quantization-with-accuracy-control-with-output.html)
- Luxonis notes that lowering the pipeline FPS reduces power, a general trade-off. — [Luxonis OAK-D Lite docs](https://docs.luxonis.com/hardware/products/OAK-D%20Lite)

### Inferences (recommended budget for the current laptop pipeline)
- Export YOLOE-26n and the Depth Anything model to OpenVINO (FP32 for n, INT8 for m and depth). Run YOLOE-26n every frame (10 fps), and depth at 320 px input every second or third frame (3 to 5 Hz), cropped to the walking corridor. Run YOLOE-26m (for mapping) only at 1 Hz or on demand, or move it off the walking path to post-processing on recorded frames.
- Decode the MJPEG at a reduced size or drop stale frames (process only the newest frame) so latency does not grow when the CPU falls behind. The CPU stuck at 100% probably also means frames were queued and stale.
- The long-term answer is still section 1: Core ML on the Neural Engine is roughly 10 to 40× faster per watt than a laptop CPU (an inference, not measured).

### Gaps
- No measured YOLOE (open-vocabulary) OpenVINO/ONNX Runtime numbers. No direct ONNX Runtime against OpenVINO comparison on the same laptop CPU. No numbers for Depth Anything V2 Small on an Intel CPU via OpenVINO. Benchmark these locally.
- The battery-saving effect of Windows power plans on sustained inference was not researched.
