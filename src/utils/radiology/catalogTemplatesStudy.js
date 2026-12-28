/* ==========================================================================
   Radiology starter catalogue, part 3: one template per examination
   (catalogue version 3).

   Versions 1 and 2 shared some templates between different examinations (one
   barium template for swallow, meal and enema; one "face" template for nasal
   bones, mandible and mastoids; a one-line general template for PET-CT, bone
   scan, MRI orbits ...). Normal text is now filled in when a report opens, so
   a template must describe only what that examination shows: a barium swallow
   must not say that the colon is normal. Every study therefore has its own.

   Text rules
     - normal findings only; nothing copied from any patient's report
     - no measurement is ever pre-filled: numbers are measurement fields, or a
       ___ blank, and a report with a ___ blank cannot be signed
     - plain studies never mention contrast enhancement
   The wording must be reviewed by a radiologist, like the rest of the
   catalogue; each lab can edit its own copy.
   ========================================================================== */

export function buildStudyTemplates(kit) {
    const { p, history, technique, comparison, finding, impression, advice, m, prostateSection, bladderSection } = kit;

    /** rows: [key, title, normal text, extra] or a ready section object */
    const make = (modality) => (key, name, opts, tech, rows, normalImpression) => {
        const { views = [], lat = false, compare = false, techTitle } = opts;
        return {
            key,
            name,
            modality,
            viewOptions: views,
            laterality: lat,
            sections: [
                history(),
                technique(tech, techTitle || (modality === "XRAY" ? "View(s)" : "Technique")),
                ...(compare ? [comparison()] : []),
                ...rows.map((r) => (Array.isArray(r) ? finding(r[0], r[1], r[2], r[3] || {}) : r)),
                impression(normalImpression),
                advice(),
            ],
        };
    };
    const X = make("XRAY");
    const U = make("USG");
    const C = make("CT");
    const M = make("MRI");
    const N = make("OTHER");
    const note = (key, title, text) => finding(key, title, text, { role: "advice" });
    const birads = () => ({ key: "birads", title: "BI-RADS assessment", role: "findings", kind: "scoring", scoring: "birads", hideIfEmpty: true });
    const filled = (...lines) => ({ defaultText: p(...lines) });

    const VIEWS2 = ["AP", "Lateral", "AP + Lateral", "Oblique"];
    const SOFT = ["soft", "Soft tissues", "No soft-tissue swelling, abnormal calcification or radio-opaque foreign body."];

    /* ================================================================ X-RAY */
    const XRAY = [
        X("xr-ribs", "X-Ray Ribs", { views: ["AP", "Oblique", "AP + Oblique"], lat: true },
            "Radiographs of the ribs.", [
                ["ribs", "Ribs", "Visualised ribs are normal in outline and density. No displaced fracture or lytic / sclerotic lesion is seen."],
                ["pleura", "Lungs & pleura", "No pneumothorax or pleural effusion. Visualised lung fields are clear."],
                ["others", "Other bones", "Visualised clavicles, scapulae and dorsal spine are normal."],
                SOFT,
                note("limitation", "Note", "Undisplaced rib fractures and costochondral injuries may not be visible on radiographs."),
            ], "No displaced rib fracture is seen. No pneumothorax."),
        X("xr-sternum", "X-Ray Sternum", { views: ["Lateral", "Oblique", "Lateral + Oblique"] },
            "Radiographs of the sternum.", [
                ["sternum", "Sternum", "Manubrium, body of the sternum and xiphisternum are normal in outline and density. No fracture or destructive lesion is seen."],
                ["joints", "Joints", "Manubriosternal joint is normally aligned. Visualised sternoclavicular joints are normal."],
                ["retro", "Retrosternal region", "Retrosternal soft tissues are normal in thickness."],
            ], "No significant abnormality is seen in the radiograph of the sternum."),
        X("xr-babygram", "X-Ray Babygram (Infant Chest & Abdomen)", { views: ["AP supine", "AP + Lateral"] },
            "AP radiograph of the chest and abdomen of the infant.", [
                ["lungs", "Lungs & pleura", "Both lungs are well expanded and clear. No pneumothorax or pleural effusion."],
                ["heart", "Heart & mediastinum", "Cardiothymic silhouette is normal for age."],
                ["diaphragm", "Diaphragm", "Both domes of the diaphragm are normal in position and outline."],
                ["bowel", "Abdomen", "Bowel gas pattern is normal. No dilated loops, pneumatosis, portal venous gas or free gas."],
                ["bones", "Bones", "Visualised bones are normal. No vertebral or rib anomaly."],
                ["tubes", "Tubes & lines", ""],
            ], "No significant abnormality is seen in the chest and abdomen."),
        X("xr-skeletal-survey", "X-Ray Skeletal Survey", { compare: true, views: ["Skull", "Spine", "Pelvis", "Chest / ribs", "Long bones"] },
            "Radiographs of the skull, spine, chest, pelvis and long bones.", [
                ["skull", "Skull", "Skull vault is normal. No lytic or sclerotic lesion."],
                ["spine", "Spine", "Vertebral bodies are normal in height and density. Pedicles are intact."],
                ["thorax", "Ribs, clavicles & scapulae", "No fracture, lytic or sclerotic lesion."],
                ["pelvis", "Pelvis & hips", "Pelvic bones and proximal femora are normal."],
                ["limbs", "Long bones", "Long bones of the upper and lower limbs are normal in outline and density. No periosteal reaction or pathological fracture."],
                ["density", "Bone density", "Overall bone density is normal for age."],
            ], "No lytic, sclerotic or destructive bone lesion is seen on the skeletal survey."),
        X("xr-nasal", "X-Ray Nasal Bones", { views: ["Lateral", "Both laterals", "Waters (OM)"] },
            "Lateral radiograph of the nasal bones.", [
                ["bones", "Nasal bones", "Nasal bones are normal in outline. No fracture or depression is seen."],
                ["spine", "Anterior nasal spine", "Anterior nasal spine is intact."],
                SOFT,
            ], "No fracture of the nasal bones is seen."),
        X("xr-facial", "X-Ray Facial Bones", { views: ["OM 15°", "OM 30°", "Lateral", "Submentovertical"] },
            "Occipitomental radiographs of the facial bones.", [
                ["bones", "Facial bones", "Maxillae, zygomatic bones, zygomatic arches and visualised nasal bones are normal in outline. No fracture is seen."],
                ["orbits", "Orbital margins", "Orbital margins are intact on both sides."],
                ["sinuses", "Paranasal sinuses", "Visualised maxillary and frontal sinuses are clear. No air-fluid level."],
                SOFT,
            ], "No facial bone fracture is seen."),
        X("xr-mandible", "X-Ray Mandible", { views: ["PA", "Lateral oblique", "PA + Lateral oblique"], lat: true },
            "Radiographs of the mandible.", [
                ["mandible", "Mandible", "Symphysis, body, angle, ramus, condylar and coronoid processes of the mandible are normal in outline and density. No fracture, cyst or destructive lesion is seen."],
                ["alveolar", "Alveolar margin", "Visualised alveolar margin and teeth are unremarkable."],
                SOFT,
            ], "No significant abnormality is seen in the radiograph of the mandible."),
        X("xr-tmj", "X-Ray TM Joints", { views: ["Open mouth", "Closed mouth", "Open + Closed mouth"], lat: true },
            "Open- and closed-mouth radiographs of both temporomandibular joints.", [
                ["right", "Right TM joint", "Mandibular condyle and articular fossa are normal in outline. Joint space is maintained. Normal forward movement of the condyle on mouth opening."],
                ["left", "Left TM joint", "Mandibular condyle and articular fossa are normal in outline. Joint space is maintained. Normal forward movement of the condyle on mouth opening."],
            ], "Both temporomandibular joints are normal."),
        X("xr-mastoid", "X-Ray Mastoids", { views: ["Schuller's", "Law's", "Towne's"], lat: true },
            "Lateral oblique radiographs of both mastoids.", [
                ["right", "Right mastoid", "Mastoid air cells are well pneumatised and clear. No sclerosis or bone destruction."],
                ["left", "Left mastoid", "Mastoid air cells are well pneumatised and clear. No sclerosis or bone destruction."],
                ["plates", "Sinus & dural plates", "Sinus plate and dural plate are intact on both sides."],
            ], "Both mastoids are normal. No radiological evidence of mastoiditis."),
        X("xr-orbit", "X-Ray Orbits", { views: ["PA", "Lateral", "PA + Lateral"], lat: true },
            "Radiographs of the orbits.", [
                ["margins", "Orbital walls", "Orbital margins and visualised walls are intact on both sides. No fracture is seen."],
                ["fb", "Radio-opaque foreign body", "No radio-opaque foreign body is seen in the region of either orbit."],
                ["sinuses", "Adjacent sinuses", "Visualised paranasal sinuses are clear."],
            ], "No fracture or radio-opaque foreign body is seen in the orbits."),
        X("xr-opg", "OPG (Orthopantomogram)", { views: ["Panoramic (OPG)"] },
            "Panoramic radiograph of the jaws.", [
                ["teeth", "Teeth", "Visualised teeth are normal in number and position. No obvious dental caries, retained root or impacted tooth is seen."],
                ["periapical", "Periapical region", "No periapical radiolucency is seen."],
                ["bone", "Alveolar bone", "Alveolar bone height is maintained."],
                ["jaws", "Maxilla & mandible", "Maxilla and mandible are normal in outline and density. No fracture, cyst or destructive lesion."],
                ["tmj", "Condyles", "Both mandibular condyles are normal in outline."],
                ["sinus", "Maxillary sinuses", "Visualised maxillary sinuses are clear."],
            ], "No significant abnormality is seen in the orthopantomogram."),
        X("xr-ceph", "X-Ray Lateral Cephalogram", { views: ["Lateral cephalogram"] },
            "True lateral cephalogram in centric occlusion.", [
                ["skeletal", "Skeletal pattern", "Maxilla and mandible show a normal anteroposterior relationship.", {
                    measurements: [
                        m("sna", "SNA angle", "°", { group: "Skeletal", normal: "82° ± 2" }),
                        m("snb", "SNB angle", "°", { group: "Skeletal", normal: "80° ± 2" }),
                        m("anb", "ANB angle", "°", { group: "Skeletal", normal: "2° ± 2" }),
                        m("fma", "Frankfort-mandibular plane angle", "°", { group: "Skeletal", normal: "25° ± 5" }),
                    ],
                }],
                ["dental", "Dental relationship", "Upper and lower incisors are normally inclined."],
                ["airway", "Airway & soft tissues", "Nasopharyngeal airway and soft-tissue profile are normal."],
                ["bones", "Bones", "Visualised skull base, jaws and upper cervical vertebrae are normal."],
            ], "Normal lateral cephalogram."),
        X("xr-iopa", "IOPA Dental X-Ray", { views: ["IOPA"] },
            "Intraoral periapical radiograph of the tooth region requested.", [
                ["tooth", "Tooth examined", "", filled("Tooth number (FDI): ___.")],
                ["crown", "Crown & root", "Crown and root are normal in outline. No caries, fracture or root resorption is seen."],
                ["periapical", "Periapical region", "Periodontal ligament space and lamina dura are normal. No periapical radiolucency."],
                ["bone", "Alveolar bone", "Crestal bone height is maintained."],
            ], "No significant periapical abnormality is seen."),
        X("xr-dlspine", "X-Ray Dorsolumbar Spine", { views: ["AP", "Lateral", "AP + Lateral"] },
            "Radiographs of the dorsolumbar spine.", [
                ["alignment", "Alignment", "Normal alignment at the dorsolumbar junction. No scoliosis, kyphotic deformity or listhesis."],
                ["bodies", "Vertebral bodies", "Vertebral bodies are normal in height and density. No wedging, fracture or destructive lesion."],
                ["discs", "Disc spaces", "Intervertebral disc spaces are maintained. No significant osteophytes."],
                ["posterior", "Posterior elements", "Pedicles and spinous processes are normal."],
                ["soft", "Paraspinal soft tissues", "Paravertebral and psoas shadows are normal."],
            ], "No significant abnormality is seen in the radiograph of the dorsolumbar spine."),
        X("xr-sacrum", "X-Ray Sacrum & Coccyx", { views: ["AP", "Lateral", "AP + Lateral"] },
            "Radiographs of the sacrum and coccyx.", [
                ["sacrum", "Sacrum", "Sacral segments are normal in outline and density. Sacral foramina and arcuate lines are intact. No fracture or destructive lesion."],
                ["coccyx", "Coccyx", "Coccygeal segments are normally aligned. No fracture or abnormal angulation."],
                ["si", "Sacroiliac joints", "Visualised sacroiliac joints are normal."],
                SOFT,
            ], "No significant abnormality is seen in the sacrum and coccyx."),
        X("xr-si", "X-Ray Sacroiliac Joints", { views: ["AP", "Oblique", "Ferguson"] },
            "Radiograph of both sacroiliac joints.", [
                ["right", "Right sacroiliac joint", "Joint space is maintained. Articular margins are smooth. No erosion, sclerosis or ankylosis."],
                ["left", "Left sacroiliac joint", "Joint space is maintained. Articular margins are smooth. No erosion, sclerosis or ankylosis."],
                ["others", "Visualised bones", "Visualised lower lumbar spine, sacrum and iliac bones are normal."],
            ], "Both sacroiliac joints are normal. No radiological evidence of sacroiliitis."),
        X("xr-hip", "X-Ray Hip Joint", { views: ["AP", "Lateral", "AP + Lateral", "AP both hips", "Frog-leg lateral"], lat: true },
            "Radiographs of the hip joint.", [
                ["femur", "Femoral head & neck", "Femoral head is normal in contour and density. Femoral neck and trochanters are intact. No fracture or avascular necrosis is seen."],
                ["acetabulum", "Acetabulum", "Acetabulum is normal in outline."],
                ["joint", "Hip joint", "Joint space is maintained. No osteophytes or erosions. Shenton's line is intact."],
                ["pelvis", "Visualised pelvis", "Visualised pelvic bones are normal."],
                SOFT,
            ], "No significant abnormality is seen in the radiograph of the hip."),
        X("xr-patella", "X-Ray Patella (Skyline View)", { views: ["Skyline", "Skyline + Lateral"], lat: true },
            "Skyline view of the patella.", [
                ["patella", "Patella", "Patella is normal in outline and density. No fracture is seen."],
                ["joint", "Patellofemoral joint", "Patellofemoral joint space is maintained. Patella is centrally placed in the trochlear groove. No tilt or subluxation."],
                SOFT,
            ], "No significant abnormality is seen in the patella and patellofemoral joint."),
        X("xr-thigh", "X-Ray Thigh (Femur)", { views: VIEWS2, lat: true },
            "Radiographs of the thigh.", [
                ["femur", "Femur", "Femur is normal in outline, density and alignment. Cortex is intact. No fracture, periosteal reaction or lytic / sclerotic lesion is seen."],
                ["joints", "Visualised joints", "Visualised hip and knee joints are normal."],
                SOFT,
            ], "No significant abnormality is seen in the radiograph of the femur."),
        X("xr-leg", "X-Ray Leg (Tibia-Fibula)", { views: VIEWS2, lat: true },
            "Radiographs of the leg.", [
                ["bones", "Tibia & fibula", "Tibia and fibula are normal in outline, density and alignment. Cortex is intact. No fracture, periosteal reaction or lytic / sclerotic lesion is seen."],
                ["joints", "Visualised joints", "Visualised knee and ankle joints are normal."],
                SOFT,
            ], "No significant abnormality is seen in the radiograph of the tibia and fibula."),
        X("xr-ankle", "X-Ray Ankle", { views: ["AP", "Lateral", "Mortise", "AP + Lateral"], lat: true },
            "Radiographs of the ankle joint.", [
                ["bones", "Bones", "Distal tibia, distal fibula, both malleoli, talus and visualised calcaneum are normal. No fracture is seen."],
                ["joint", "Ankle joint", "Ankle mortise is congruent. Tibiotalar joint space is maintained. Talar dome is smooth."],
                ["syndesmosis", "Distal tibiofibular joint", "Distal tibiofibular joint is normally aligned."],
                SOFT,
            ], "No significant abnormality is seen in the radiograph of the ankle."),
        X("xr-foot", "X-Ray Foot", { views: ["AP", "Oblique", "Lateral", "AP + Oblique"], lat: true },
            "Radiographs of the foot.", [
                ["tarsals", "Tarsal bones", "Tarsal bones are normal in outline and alignment. No fracture is seen."],
                ["metatarsals", "Metatarsals & phalanges", "Metatarsals and phalanges are normal in outline and density. No fracture, erosion or destructive lesion."],
                ["joints", "Joints", "Tarsometatarsal, metatarsophalangeal and interphalangeal joints are normally aligned. Joint spaces are maintained."],
                SOFT,
            ], "No significant abnormality is seen in the radiograph of the foot."),
        X("xr-heel", "X-Ray Calcaneum (Heel)", { views: ["Axial", "Lateral", "Axial + Lateral"], lat: true },
            "Radiographs of the calcaneum.", [
                ["bone", "Calcaneum", "Calcaneum is normal in outline and trabecular pattern. No fracture is seen. No plantar or posterior calcaneal spur."],
                ["joint", "Subtalar joint", "Subtalar joint space is maintained."],
                ["soft", "Heel soft tissues", "Heel pad and Achilles tendon shadow are normal."],
            ], "No significant abnormality is seen in the radiograph of the calcaneum."),
        X("xr-toes", "X-Ray Toes", { views: ["AP", "Oblique", "Lateral", "AP + Oblique"], lat: true },
            "Radiographs of the toes.", [
                ["bones", "Phalanges & metatarsal heads", "Phalanges and metatarsal heads are normal in outline and density. No fracture, erosion or bone destruction."],
                ["joints", "Joints", "Metatarsophalangeal and interphalangeal joints are normal in alignment and joint space."],
                SOFT,
            ], "No significant abnormality is seen in the radiograph of the toes."),
        X("xr-long-leg", "X-Ray Long Leg Standing (Scanogram)", { views: ["Standing AP"] },
            "Standing full-length AP radiograph of both lower limbs from the hips to the ankles.", [
                ["right", "Right lower limb", "Mechanical axis passes through the centre of the knee. No varus or valgus malalignment.", {
                    measurements: [
                        m("rLen", "Right limb length", "cm", { group: "Right" }),
                        m("rHka", "Right hip-knee-ankle angle", "°", { group: "Right", normal: "180° ± 3" }),
                    ],
                }],
                ["left", "Left lower limb", "Mechanical axis passes through the centre of the knee. No varus or valgus malalignment.", {
                    measurements: [
                        m("lLen", "Left limb length", "cm", { group: "Left" }),
                        m("lHka", "Left hip-knee-ankle angle", "°", { group: "Left", normal: "180° ± 3" }),
                    ],
                }],
                ["lld", "Limb length discrepancy", "No significant limb length discrepancy."],
                ["bones", "Bones & joints", "Visualised bones and the hip, knee and ankle joints are normal."],
            ], "Normal mechanical alignment of both lower limbs. No significant limb length discrepancy."),
        X("xr-shoulder", "X-Ray Shoulder", { views: ["AP", "Axial", "Scapular Y", "AP + Axial"], lat: true },
            "Radiographs of the shoulder.", [
                ["bones", "Bones", "Proximal humerus, glenoid, acromion, coracoid process and visualised clavicle are normal. No fracture is seen."],
                ["gh", "Glenohumeral joint", "Humeral head is normally located in the glenoid. Joint space is maintained."],
                ["ac", "Acromioclavicular joint", "Acromioclavicular joint is normal in alignment and width."],
                ["soft", "Soft tissues", "Subacromial space is maintained. No periarticular calcification."],
            ], "No significant abnormality is seen in the radiograph of the shoulder."),
        X("xr-clavicle", "X-Ray Clavicle", { views: ["AP", "Cephalad AP", "AP + Cephalad"], lat: true },
            "Radiograph of the clavicle.", [
                ["clavicle", "Clavicle", "Clavicle is normal in outline and density. No fracture or destructive lesion is seen."],
                ["joints", "Joints", "Acromioclavicular and visualised sternoclavicular joints are normally aligned."],
                ["others", "Visualised chest", "Visualised upper ribs and lung apex are normal."],
            ], "No significant abnormality is seen in the radiograph of the clavicle."),
        X("xr-scapula", "X-Ray Scapula", { views: ["AP", "Lateral (Y)", "AP + Lateral"], lat: true },
            "Radiographs of the scapula.", [
                ["scapula", "Scapula", "Body, spine, acromion, coracoid process and glenoid of the scapula are normal in outline. No fracture or destructive lesion is seen."],
                ["joints", "Joints", "Glenohumeral and acromioclavicular joints are normally aligned."],
                ["ribs", "Visualised ribs", "Visualised ribs are normal."],
            ], "No significant abnormality is seen in the radiograph of the scapula."),
        X("xr-arm", "X-Ray Arm (Humerus)", { views: VIEWS2, lat: true },
            "Radiographs of the arm.", [
                ["humerus", "Humerus", "Humerus is normal in outline, density and alignment. Cortex is intact. No fracture, periosteal reaction or lytic / sclerotic lesion is seen."],
                ["joints", "Visualised joints", "Visualised shoulder and elbow joints are normal."],
                SOFT,
            ], "No significant abnormality is seen in the radiograph of the humerus."),
        X("xr-elbow", "X-Ray Elbow", { views: VIEWS2, lat: true },
            "Radiographs of the elbow joint.", [
                ["bones", "Bones", "Distal humerus, radial head and neck, olecranon and coronoid process are normal. No fracture is seen."],
                ["joint", "Elbow joint", "Joint is congruent with maintained joint space. Radiocapitellar and anterior humeral lines are normal."],
                ["fatpads", "Fat pads", "No displaced fat pad to suggest joint effusion."],
                SOFT,
            ], "No significant abnormality is seen in the radiograph of the elbow."),
        X("xr-forearm", "X-Ray Forearm", { views: VIEWS2, lat: true },
            "Radiographs of the forearm.", [
                ["bones", "Radius & ulna", "Radius and ulna are normal in outline, density and alignment. Cortex is intact. No fracture, periosteal reaction or lytic / sclerotic lesion is seen."],
                ["joints", "Visualised joints", "Visualised elbow, wrist and distal radioulnar joints are normal."],
                SOFT,
            ], "No significant abnormality is seen in the radiograph of the forearm."),
        X("xr-wrist", "X-Ray Wrist", { views: ["PA", "AP", "Lateral", "AP + Lateral", "Oblique"], lat: true },
            "Radiographs of the wrist.", [
                ["bones", "Distal radius & ulna", "Distal radius and ulna are normal. No fracture is seen."],
                ["carpals", "Carpal bones", "Carpal bones are normal in outline, density and alignment. Carpal arcs are maintained."],
                ["joints", "Joints", "Radiocarpal, intercarpal and distal radioulnar joints are normal. No erosion."],
                SOFT,
            ], "No significant abnormality is seen in the radiograph of the wrist."),
        X("xr-scaphoid", "X-Ray Scaphoid", { views: ["PA ulnar deviation", "Oblique", "Lateral"], lat: true },
            "Scaphoid series of the wrist.", [
                ["scaphoid", "Scaphoid", "Scaphoid is normal in outline and density. No fracture line or sclerosis of the proximal pole is seen."],
                ["carpals", "Other carpal bones", "Other carpal bones are normal in outline and alignment. Scapholunate interval is not widened."],
                ["bones", "Distal radius & ulna", "Distal radius and ulna are normal."],
                note("limitation", "Note", "A recent undisplaced scaphoid fracture may not be visible. If clinical suspicion persists, repeat radiographs after 10 - 14 days or MRI may be considered."),
            ], "No scaphoid fracture is seen in the present radiographs."),
        X("xr-hand", "X-Ray Hand", { views: ["AP", "Oblique", "Lateral", "AP + Oblique"], lat: true },
            "Radiographs of the hand.", [
                ["bones", "Metacarpals & phalanges", "Metacarpals and phalanges are normal in outline and density. No fracture or destructive lesion is seen."],
                ["carpals", "Carpal bones", "Visualised carpal bones are normal."],
                ["joints", "Joints", "Carpometacarpal, metacarpophalangeal and interphalangeal joint spaces are maintained. No erosion or periarticular osteopenia."],
                SOFT,
            ], "No significant abnormality is seen in the radiograph of the hand."),
        X("xr-finger", "X-Ray Finger / Thumb", { views: ["AP", "Lateral", "AP + Lateral", "Oblique"], lat: true },
            "Radiographs of the finger / thumb.", [
                ["digit", "Digit examined", "", filled("___.")],
                ["bones", "Phalanges", "Phalanges are normal in outline and density. No fracture, erosion or bone destruction is seen."],
                ["joints", "Joints", "Interphalangeal and metacarpophalangeal joints are normally aligned with maintained joint spaces."],
                SOFT,
            ], "No significant abnormality is seen in the radiograph of the digit examined."),
        /* ---- contrast studies ---- */
        X("xr-barium-swallow", "Barium Swallow", { techTitle: "Technique" },
            "Oral barium sulphate was given under fluoroscopy; spot films of the pharynx and oesophagus were obtained.", [
                ["pharynx", "Pharynx & cricopharynx", "Normal passage of contrast through the pharynx. No aspiration, pooling or pouch."],
                ["oesophagus", "Oesophagus", "Oesophagus is normal in course, calibre and mucosal outline. No stricture, filling defect, ulcer or extrinsic impression."],
                ["motility", "Peristalsis", "Normal peristalsis with prompt passage of contrast."],
                ["gej", "Gastro-oesophageal junction", "Gastro-oesophageal junction is normal. No hiatus hernia or reflux is seen during the study."],
            ], "Normal barium swallow study."),
        X("xr-barium-meal", "Barium Meal (Upper GI)", { techTitle: "Technique" },
            "Oral barium sulphate with fluoroscopy and spot films of the stomach and duodenum.", [
                ["oesophagus", "Lower oesophagus", "Visualised lower oesophagus and gastro-oesophageal junction are normal."],
                ["stomach", "Stomach", "Stomach is normal in position, size, distensibility and mucosal pattern. No ulcer crater or filling defect."],
                ["pylorus", "Pylorus & emptying", "Pylorus is normal. Gastric emptying is prompt."],
                ["duodenum", "Duodenum", "Duodenal cap and C-loop are normal in outline. No ulcer, deformity or widening."],
            ], "Normal barium meal study."),
        X("xr-bmft", "Barium Meal Follow Through", { techTitle: "Technique" },
            "Oral barium sulphate with serial radiographs until contrast reached the caecum; spot films of the ileocaecal region were obtained.", [
                ["stomach", "Stomach & duodenum", "Stomach and duodenum are normal. Duodenojejunal flexure is normally placed."],
                ["jejunum", "Jejunum", "Jejunal loops are normal in calibre and fold pattern."],
                ["ileum", "Ileum", "Ileal loops are normal in calibre and fold pattern. No stricture, dilatation, separation of loops or fistula."],
                ["ic", "Ileocaecal region", "Terminal ileum, ileocaecal junction and caecum are normal."],
                ["transit", "Transit", "Small bowel transit time is within normal limits."],
            ], "Normal barium meal follow-through study."),
        X("xr-barium-enema", "Barium Enema", { techTitle: "Technique" },
            "Rectal barium sulphate (with air insufflation where stated) under fluoroscopy; spot and overhead films were obtained.", [
                ["rectum", "Rectum & sigmoid colon", "Rectum and sigmoid colon are normal in calibre, distensibility and outline."],
                ["colon", "Colon", "Descending, transverse and ascending colon show normal calibre and haustration. No stricture, filling defect, ulceration or diverticula."],
                ["caecum", "Caecum & ileocaecal junction", "Caecum is normal in outline."],
                ["evacuation", "Post-evacuation film", "Satisfactory evacuation with a normal mucosal pattern."],
            ], "Normal barium enema study."),
        X("xr-mcu", "MCU (Micturating Cystourethrogram)", { techTitle: "Technique" },
            "Under aseptic precautions the bladder was filled through a catheter with diluted water-soluble contrast; filling, voiding and post-void films were obtained.", [
                ["bladder", "Urinary bladder", "Urinary bladder is normal in capacity, shape and outline. No filling defect, trabeculation or diverticulum."],
                ["vur", "Vesicoureteric reflux", "No vesicoureteric reflux is seen on either side during filling or voiding."],
                ["urethra", "Urethra", "Urethra is normal in calibre during voiding. No obstruction is seen."],
                ["pvr", "Post-void film", "No significant post-void residue."],
            ], "Normal micturating cystourethrogram. No vesicoureteric reflux."),
        X("xr-rgu", "RGU (Retrograde Urethrogram)", { techTitle: "Technique" },
            "Under aseptic precautions water-soluble contrast was injected retrogradely into the urethra; oblique spot films were obtained.", [
                ["anterior", "Anterior urethra", "Penile and bulbar urethra are normal in calibre and outline. No stricture, filling defect or diverticulum."],
                ["posterior", "Posterior urethra", "Contrast passes freely through the membranous and prostatic urethra into the bladder."],
                ["leak", "Extravasation", "No extravasation of contrast or false passage."],
            ], "Normal retrograde urethrogram. No urethral stricture."),
        X("xr-fistulogram", "Fistulogram / Sinogram", { techTitle: "Technique" },
            "Under aseptic precautions water-soluble contrast was injected through the external opening; spot films were obtained in multiple projections.", [
                ["opening", "External opening", "", filled("Site: ___.")],
                ["tract", "Tract", "A blind-ending superficial tract is outlined. No branching or secondary tract.", { measurements: [m("tractLen", "Length of tract", "cm", { group: "Tract" })] }],
                ["communication", "Communication", "No communication with bowel, bone, joint or any deep cavity is seen."],
                ["bones", "Bones", "Underlying bones are normal."],
            ], "Blind-ending sinus tract without deep communication."),
        X("xr-sialogram", "Sialogram", { techTitle: "Technique", lat: true },
            "After cannulation of the salivary duct, water-soluble contrast was injected; filling and post-secretory films were obtained.", [
                ["plain", "Plain film", "No radio-opaque calculus is seen."],
                ["duct", "Main duct", "Main salivary duct is normal in calibre and outline. No stricture, filling defect or dilatation."],
                ["gland", "Intraglandular ducts", "Intraglandular ducts show normal arborisation. No sialectasis or displacement."],
                ["empty", "Post-secretory film", "Prompt emptying of contrast."],
            ], "Normal sialogram."),
        X("xr-tube-cholangiogram", "T-Tube Cholangiogram", { techTitle: "Technique" },
            "Water-soluble contrast was injected through the T-tube under fluoroscopy after a control film.", [
                ["tube", "T-tube", "T-tube is in position in the bile duct."],
                ["ihbr", "Intrahepatic ducts", "Right and left hepatic ducts and intrahepatic biliary radicles are normal in calibre."],
                ["cbd", "Common duct", "Common hepatic and common bile ducts are normal in calibre. No filling defect to suggest a residual calculus. No stricture."],
                ["flow", "Flow into duodenum", "Free flow of contrast into the duodenum. No leak."],
            ], "Normal T-tube cholangiogram. No residual calculus, obstruction or leak."),
        X("xr-dcg", "Dacryocystogram (DCG)", { techTitle: "Technique", lat: true },
            "After cannulation of the lacrimal canaliculus, water-soluble contrast was injected and films were obtained.", [
                ["canaliculi", "Canaliculi", "Canaliculi are patent and normal in calibre."],
                ["sac", "Lacrimal sac", "Lacrimal sac is normal in size and outline. No filling defect."],
                ["duct", "Nasolacrimal duct", "Nasolacrimal duct is patent with free passage of contrast into the nasal cavity."],
            ], "Normal dacryocystogram. Patent nasolacrimal drainage."),
        X("xr-loopogram", "Loopogram / Distal Colostogram", { techTitle: "Technique" },
            "Water-soluble contrast was instilled through the stoma under fluoroscopy; spot films were obtained.", [
                ["loop", "Bowel loop", "Bowel loop distal to the stoma is normal in calibre and outline. No stricture or filling defect."],
                ["distal", "Distal extent", "Contrast passes freely up to the distal end of the segment."],
                ["leak", "Leak / fistula", "No leak or fistulous communication is seen."],
            ], "Normal contrast study of the distal loop. No leak, stricture or fistula."),
    ];

    /* =========================================================== ULTRASOUND */
    const SHOULDER_USG = [
        ["supra", "Supraspinatus", "Supraspinatus tendon is normal in thickness and echotexture. No partial or full-thickness tear."],
        ["infra", "Infraspinatus & teres minor", "Infraspinatus and teres minor tendons are intact."],
        ["subscap", "Subscapularis", "Subscapularis tendon is intact."],
        ["biceps", "Long head of biceps", "Long head of biceps tendon lies in the bicipital groove. No tendon sheath effusion."],
        ["bursa", "Subacromial-subdeltoid bursa", "Bursa is not distended."],
        ["acj", "Acromioclavicular & glenohumeral joints", "Acromioclavicular joint is normal. No glenohumeral joint effusion."],
        ["dynamic", "Dynamic assessment", "No subacromial impingement on abduction."],
    ];
    const USG = [
        U("usg-trus", "USG TRUS (Transrectal Prostate)", {},
            "Transrectal ultrasonography of the prostate was performed with an endocavitary probe after informed consent.", [
                prostateSection(),
                ["zones", "Peripheral & transition zones", "Peripheral zone is homogeneous. No focal hypoechoic lesion or abnormal vascularity. Transition zone is normal.", { gender: "M" }],
                ["capsule", "Capsule", "Prostatic capsule is smooth and intact.", { gender: "M" }],
                ["sv", "Seminal vesicles & ejaculatory ducts", "Seminal vesicles are symmetrical and normal. Ejaculatory ducts are not dilated.", { gender: "M" }],
                ["rectum", "Rectal wall", "Visualised rectal wall is normal."],
            ], "No significant abnormality is detected on transrectal ultrasound of the prostate."),
        U("usg-kub-pvr", "USG KUB with PVR", {},
            "Ultrasonography of the kidneys, ureters and urinary bladder was performed before and after voiding.", [
                ...kit.kidneySections(),
                kit.uretersSection(),
                bladderSection(),
                ["pvrtext", "Post-void study", "No significant post-void residue."],
                prostateSection(),
            ], "No significant abnormality is detected in the kidneys, ureters and urinary bladder. No significant post-void residue."),
        U("usg-axilla", "USG Axilla", { lat: true },
            "High-resolution ultrasonography of the axilla was performed with a linear probe.", [
                ["nodes", "Lymph nodes", "No enlarged or morphologically abnormal axillary lymph node. Visualised nodes show a preserved fatty hilum and thin cortex.", {
                    measurements: [
                        m("axNode", "Largest node short axis", "mm", { group: "Nodes" }),
                        m("axCortex", "Cortical thickness", "mm", { group: "Nodes", max: 3, normal: "<= 3 mm" }),
                    ],
                }],
                ["soft", "Skin & soft tissues", "Skin, subcutaneous fat and muscles are normal. No mass, collection or accessory breast tissue."],
                ["vessels", "Vessels", "Axillary artery and vein are patent."],
            ], "No significant abnormality is detected in the axilla."),
        U("usg-breast-single", "USG Breast (Single Side)", { lat: true },
            "High-resolution ultrasonography of the breast and ipsilateral axilla was performed with a linear probe.", [
                ["breast", "Breast parenchyma", "Normal fibroglandular tissue. No focal solid or cystic lesion. No architectural distortion.", {
                    measurements: [
                        m("lesL", "Lesion length", "mm", { group: "Lesion" }),
                        m("lesW", "Lesion width", "mm", { group: "Lesion" }),
                        m("lesD", "Lesion depth (AP)", "mm", { group: "Lesion" }),
                    ],
                }],
                ["nac", "Nipple-areolar complex & ducts", "Nipple-areolar complex is normal. Ducts are not dilated."],
                ["axilla", "Axilla", "No abnormal axillary lymph node on the side examined."],
                birads(),
            ], "No sonographic abnormality in the breast examined. BI-RADS 1: Negative."),
        U("usg-msk-shoulder", "USG Shoulder", { lat: true },
            "High-resolution ultrasonography of the shoulder with dynamic assessment was performed.", SHOULDER_USG,
            "Normal ultrasound of the shoulder. No rotator cuff tear."),
        U("usg-msk-knee", "USG Knee", { lat: true },
            "High-resolution ultrasonography of the knee was performed with a linear probe.", [
                ["effusion", "Joint", "No significant joint effusion or synovial thickening."],
                ["extensor", "Quadriceps & patellar tendons", "Quadriceps and patellar tendons are normal in thickness and echotexture. No tear."],
                ["collaterals", "Collateral ligaments", "Medial and lateral collateral ligaments are intact."],
                ["menisci", "Visualised menisci", "Visualised peripheral parts of the menisci are normal. No extrusion or parameniscal cyst."],
                ["popliteal", "Popliteal fossa", "No Baker's cyst. Popliteal vessels are patent."],
                ["bursa", "Bursae & soft tissues", "No bursitis or soft-tissue collection."],
                note("limitation", "Note", "Cruciate ligaments, deeper menisci and articular cartilage are not fully assessed by ultrasound. MRI may be considered if clinically indicated."),
            ], "No significant sonographic abnormality of the knee."),
        U("usg-doppler-avf", "AV Fistula Doppler", { lat: true },
            "Grey-scale, colour and spectral Doppler of the arteriovenous fistula, feeding artery and draining vein was performed.", [
                ["artery", "Feeding artery", "Feeding artery is patent with a low-resistance waveform.", {
                    measurements: [m("faPsv", "Feeding artery PSV", "cm/s", { group: "Artery", decimals: 0 })],
                }],
                ["anastomosis", "Anastomosis", "Anastomosis is patent. No significant stenosis.", {
                    measurements: [m("anPsv", "Anastomosis PSV", "cm/s", { group: "Anastomosis", decimals: 0 })],
                }],
                ["vein", "Draining vein", "Draining vein is patent and compressible. No thrombus, stenosis or aneurysm.", {
                    measurements: [
                        m("dvDia", "Draining vein diameter", "mm", { group: "Vein", min: 6, normal: ">= 6 mm (mature fistula)" }),
                        m("dvDepth", "Depth from skin", "mm", { group: "Vein", max: 6, normal: "<= 6 mm" }),
                        m("avfFlow", "Access flow volume", "ml/min", { group: "Vein", min: 600, normal: ">= 600 ml/min", decimals: 0 }),
                    ],
                }],
                ["others", "Others", "No perifistular haematoma, collection or pseudoaneurysm."],
            ], "Patent arteriovenous fistula. No significant stenosis or thrombosis."),
        U("usg-doppler-tcd", "Transcranial Doppler (TCD)", {},
            "Transcranial Doppler was performed through the transtemporal, transorbital and suboccipital windows.", [
                ["anterior", "Anterior circulation", "Both middle and anterior cerebral arteries show normal flow direction, velocity and waveform.", {
                    measurements: [
                        m("rMca", "Right MCA mean velocity", "cm/s", { group: "MCA", decimals: 0 }),
                        m("lMca", "Left MCA mean velocity", "cm/s", { group: "MCA", decimals: 0 }),
                        m("rMcaPi", "Right MCA PI", "", { group: "MCA", decimals: 2 }),
                        m("lMcaPi", "Left MCA PI", "", { group: "MCA", decimals: 2 }),
                    ],
                }],
                ["posterior", "Posterior circulation", "Posterior cerebral, vertebral and basilar arteries show normal flow direction and waveform.", {
                    measurements: [m("baMv", "Basilar artery mean velocity", "cm/s", { group: "Basilar", decimals: 0 })],
                }],
                ["symmetry", "Symmetry", "No significant side-to-side asymmetry. No evidence of focal stenosis or vasospasm."],
                ["window", "Acoustic window", "Acoustic windows are adequate."],
            ], "Normal transcranial Doppler study."),
    ];

    /* =================================================================== CT */
    const abdomenOrgans = ({ contrast }) => [
        ["liver", "Liver", `Liver is normal in size, outline and attenuation${contrast ? " with homogeneous enhancement" : ""}. No focal lesion${contrast ? "" : " is seen on the plain study"}. Intrahepatic biliary radicles are not dilated.${contrast ? " Portal and hepatic veins are patent." : ""}`],
        ["gb", "Gall bladder & CBD", "Gall bladder is normal in distension and wall thickness. No radio-dense calculus. Common bile duct is not dilated."],
        ["pancreas", "Pancreas", `Pancreas is normal in size and attenuation${contrast ? " with normal enhancement" : ""}. Main pancreatic duct is not dilated. No peripancreatic fat stranding or collection.`],
        ["spleen", "Spleen", "Spleen is normal in size and attenuation. No focal lesion."],
        ["adrenals", "Adrenals", "Both adrenal glands are normal."],
        ["kidneys", "Kidneys & ureters", `Both kidneys are normal in size, shape and position${contrast ? " with symmetrical enhancement and excretion" : ""}. No calculus or hydronephrosis. Ureters are not dilated.`],
    ];
    const abdomenRest = ({ contrast }) => [
        ["bowel", "Stomach & bowel", `Stomach, small bowel and colon are normal in calibre. No abnormal wall thickening${contrast ? " or enhancement" : ""}. Appendix is normal.`],
        ["bladder", "Urinary bladder", "Urinary bladder is normal in outline and wall thickness. No calculus."],
        ["prostate", "Prostate & seminal vesicles", "Prostate and seminal vesicles are normal.", { gender: "M" }],
        ["uterus", "Uterus & adnexa", "Uterus is normal in size. No adnexal mass.", { gender: "F" }],
        ["nodes", "Lymph nodes & vessels", `No significant lymphadenopathy. Aorta and IVC are normal in calibre${contrast ? " and patent" : ""}.`],
        ["peritoneum", "Peritoneum & mesentery", "No ascites, free air or collection. Mesenteric fat is normal."],
        ["bones", "Bones & lung bases", "Visualised bones, abdominal wall and lung bases are normal."],
    ];
    const plainNote = () => note("limitation", "Note", "Solid organs, bowel wall and vessels are incompletely assessed on a study without intravenous contrast.");
    const ANGIO = " after bolus injection of intravenous iodinated contrast, with MPR, MIP and volume-rendered reconstructions.";
    const ctSpine = (key, name, region, extra) =>
        C(key, name, { views: ["Plain", "Plain + 3D"] }, `Thin axial CT sections of the ${region} spine with sagittal and coronal reconstructions.`, [
            ["alignment", "Alignment", extra.alignment],
            ["bodies", "Vertebral bodies", "Vertebral bodies are normal in height and density. No fracture, lytic or sclerotic lesion."],
            ["posterior", "Posterior elements", "Pedicles, laminae, facet joints and spinous processes are intact."],
            ["discs", "Disc spaces", "Intervertebral disc spaces are maintained. No significant disc herniation is seen on CT."],
            ["canal", "Spinal canal & foramina", "Spinal canal and neural foramina are adequate."],
            ...(extra.rows || []),
            ["soft", "Soft tissues", extra.soft],
        ], `No significant abnormality is seen in the ${region} spine.`);
    const CT = [
        C("ct-abdomen-plain", "CT Whole Abdomen (Plain)", { views: ["Plain"], compare: true },
            "Plain axial MDCT sections of the abdomen and pelvis with multiplanar reconstructions.",
            [...abdomenOrgans({ contrast: false }), ...abdomenRest({ contrast: false }), plainNote()],
            "No significant abnormality is seen on plain CT of the abdomen and pelvis."),
        C("ct-abdomen-contrast", "CT Whole Abdomen (Plain & Contrast)", { views: ["Plain + Contrast", "Oral + IV contrast"], compare: true },
            "Axial MDCT sections of the abdomen and pelvis before and after intravenous iodinated contrast with multiplanar reconstructions.",
            [...abdomenOrgans({ contrast: true }), ...abdomenRest({ contrast: true })],
            "No significant abnormality is seen on contrast-enhanced CT of the abdomen and pelvis."),
        C("ct-abdomen-triple", "CT Abdomen Triple Phase (Liver)", { views: ["Triple phase"], compare: true },
            "Multiphasic CT of the abdomen (plain, arterial, portal venous and delayed phases) with multiplanar reconstructions.", [
                ["liver", "Liver", "Liver is normal in size, outline and attenuation. No arterially enhancing lesion or lesion showing washout is seen in the portal venous or delayed phase."],
                ["vessels", "Hepatic vasculature", "Hepatic artery, portal vein, splenic vein, superior mesenteric vein and hepatic veins are patent. No thrombus or collaterals."],
                ["biliary", "Biliary system", "Gall bladder is normal. Intra- and extrahepatic bile ducts are not dilated."],
                ...abdomenOrgans({ contrast: true }).slice(2),
                ["others", "Other findings", "Visualised bowel is normal. No lymphadenopathy or ascites. Visualised bones and lung bases are normal."],
            ], "No focal hepatic lesion is seen on multiphasic CT."),
        C("ct-enterography", "CT Enterography", { views: ["Oral + IV contrast"] },
            "CT of the abdomen and pelvis after neutral oral contrast and intravenous iodinated contrast (enteric phase) with multiplanar reconstructions.", [
                ["distension", "Bowel distension", "Small bowel distension is satisfactory."],
                ["jejunum", "Jejunum & ileum", "Jejunal and ileal loops are normal in calibre, wall thickness and enhancement. No stricture, mass or fistula."],
                ["ic", "Terminal ileum & ileocaecal junction", "Terminal ileum, ileocaecal junction and appendix are normal."],
                ["colon", "Colon", "Visualised colon is normal."],
                ["mesentery", "Mesentery & nodes", "Mesenteric fat and vessels are normal. No significant lymphadenopathy, collection or ascites."],
                ["solid", "Solid organs", "Liver, spleen, pancreas and kidneys are normal."],
            ], "Normal CT enterography. No evidence of small bowel inflammation or stricture."),
        C("ct-colonography", "CT Colonography (Virtual Colonoscopy)", { views: ["Supine + Prone"] },
            "Low-dose CT of the abdomen in supine and prone positions after bowel preparation and colonic insufflation, with 2D and endoluminal 3D review.", [
                ["prep", "Preparation & distension", "Bowel preparation and colonic distension are adequate."],
                ["rectum", "Rectum & sigmoid colon", "Rectum and sigmoid colon are normal. No polyp, mass or stricture."],
                ["left", "Descending & transverse colon", "Descending and transverse colon are normal. No polyp, mass or stricture."],
                ["right", "Ascending colon & caecum", "Ascending colon and caecum are normal. No polyp, mass or stricture."],
                ["extra", "Extracolonic findings", "No significant extracolonic abnormality is seen on this low-dose study."],
                note("limitation", "Note", "Flat lesions and polyps smaller than 6 mm may not be detected."),
            ], "No significant colonic polyp or mass is seen on CT colonography."),
        C("ct-brain-contrast", "CT Brain (Plain & Contrast)", { views: ["Plain + Contrast"], compare: true },
            "Axial MDCT sections of the brain from the skull base to the vertex before and after intravenous iodinated contrast.", [
                ["parenchyma", "Brain parenchyma", "Cerebral and cerebellar hemispheres show normal attenuation and grey-white matter differentiation. No haemorrhage, infarct or mass effect."],
                ["enhancement", "Post-contrast study", "No abnormal parenchymal, meningeal or ring enhancement. Visualised dural venous sinuses opacify normally."],
                ["ventricles", "Ventricles & cisterns", "Ventricular system and basal cisterns are normal in size and configuration."],
                ["midline", "Midline & extra-axial spaces", "No midline shift. No extra-axial collection."],
                ["posterior", "Posterior fossa", "Brainstem, cerebellum and fourth ventricle are normal."],
                ["bones", "Bones, sinuses & mastoids", "Calvarium and skull base are intact. Visualised paranasal sinuses and mastoid air cells are clear."],
            ], "No significant intracranial abnormality is seen on plain and contrast CT."),
        C("ct-chest-contrast", "CT Chest (Plain & Contrast)", { views: ["Plain + Contrast"], compare: true },
            "Axial MDCT sections of the chest before and after intravenous iodinated contrast with multiplanar reconstructions.", [
                ["lungs", "Lungs", "Both lungs are clear. No consolidation, mass, nodule, cavity or interstitial thickening."],
                ["airways", "Airways", "Trachea, main bronchi and segmental bronchi are patent. No bronchiectasis."],
                ["mediastinum", "Mediastinum & hila", "No mediastinal or hilar mass or significant lymphadenopathy. No abnormal enhancement."],
                ["vessels", "Heart & great vessels", "Heart is normal in size. Aorta and pulmonary arteries are normal in calibre and opacify normally."],
                ["pleura", "Pleura & pericardium", "No pleural or pericardial effusion. No pneumothorax."],
                ["upperabd", "Upper abdomen", "Visualised upper abdominal organs are unremarkable."],
                ["bones", "Chest wall & bones", "Visualised bones and chest wall are normal."],
            ], "No significant abnormality is seen on contrast-enhanced CT of the chest."),
        C("ct-ldct", "Low-Dose CT Chest (Lung Screening)", { views: ["Plain (low dose)"], compare: true },
            "Low-dose non-contrast CT of the chest in inspiration for lung cancer screening.", [
                ["nodules", "Lung nodules", "No lung nodule is seen.", { measurements: [m("nodule", "Largest nodule mean diameter", "mm", { group: "Nodule" })] }],
                ["parenchyma", "Lung parenchyma & airways", "No emphysema, fibrosis or consolidation. Airways are patent."],
                ["mediastinum", "Mediastinum & pleura", "No mediastinal lymphadenopathy. No pleural effusion."],
                ["heart", "Heart & coronary arteries", "Heart is normal in size. No visible coronary artery calcification."],
                ["others", "Other findings", "Visualised upper abdomen and bones are unremarkable."],
            ], "No suspicious lung nodule (Lung-RADS category 1). Continue screening as advised."),
        C("ct-orbit", "CT Orbits", { views: ["Plain", "Plain + Contrast"], lat: true },
            "Thin axial CT sections of the orbits with coronal and sagittal reconstructions.", [
                ["globes", "Globes", "Both globes are normal in size and shape. Lenses are normally placed. No intraocular calcification or foreign body."],
                ["muscles", "Extraocular muscles", "Extraocular muscles are normal in size and symmetry."],
                ["nerve", "Optic nerves & retrobulbar fat", "Optic nerves are normal in calibre. Retrobulbar fat is clear. No proptosis or mass."],
                ["lacrimal", "Lacrimal glands", "Both lacrimal glands are normal."],
                ["walls", "Orbital walls & apices", "Orbital walls are intact. Orbital apices are normal."],
                ["sinuses", "Sinuses & visualised brain", "Visualised paranasal sinuses and brain are normal."],
            ], "No significant abnormality is seen in the orbits."),
        C("ct-dental", "CBCT Dental", { views: ["Maxilla", "Mandible", "Both jaws", "Sectional"] },
            "Cone-beam CT of the jaws with panoramic, axial and cross-sectional reconstructions.", [
                ["region", "Region examined", "", filled("Tooth / site (FDI): ___.")],
                ["teeth", "Teeth & periapical region", "No periapical lesion, root fracture or root resorption is seen in the region examined."],
                ["bone", "Alveolar bone", "Alveolar ridge is normal in outline and density.", {
                    measurements: [
                        m("ridgeH", "Available bone height", "mm", { group: "Implant site" }),
                        m("ridgeW", "Available bone width", "mm", { group: "Implant site" }),
                    ],
                }],
                ["canal", "Mandibular canal", "Mandibular canal and mental foramen are normal in course where included."],
                ["sinus", "Maxillary sinuses", "Maxillary sinus floor is intact and the sinuses are clear where included."],
            ], "No significant abnormality is seen in the region examined."),
        C("ct-whole-body", "CT Whole Body (Trauma / Staging)", { views: ["Plain", "Contrast", "Plain + Contrast"], compare: true },
            "MDCT of the head, neck, chest, abdomen and pelvis with intravenous iodinated contrast and multiplanar reconstructions.", [
                ["brain", "Brain", "No intracranial haemorrhage, mass effect or focal lesion. Skull is intact."],
                ["neck", "Neck", "Airway is patent. No mass, collection or significant lymphadenopathy."],
                ["chest", "Chest", "Lungs are clear. No pneumothorax, haemothorax or pleural effusion. Mediastinum and great vessels are normal."],
                ["abdomen", "Abdomen", "Liver, spleen, pancreas, adrenals and kidneys are normal. No laceration, haematoma or focal lesion. No free fluid or free air."],
                ["pelvis", "Pelvis", "Urinary bladder and pelvic organs are normal."],
                ["spine", "Spine", "Vertebral alignment and heights are maintained. No fracture or destructive lesion."],
                ["bones", "Other bones", "Ribs, sternum, shoulder girdle and pelvis are intact."],
            ], "No significant abnormality is seen on whole-body CT."),
        ctSpine("ct-cspine", "CT Cervical Spine", "cervical", {
            alignment: "Cervical lordosis and vertebral alignment are normal.",
            rows: [["cvj", "Craniovertebral junction", "Craniovertebral junction is normal. Odontoid process is intact. Atlantoaxial alignment is normal."]],
            soft: "Prevertebral soft tissues are normal.",
        }),
        ctSpine("ct-dspine", "CT Dorsal Spine", "dorsal", {
            alignment: "Dorsal kyphosis and vertebral alignment are normal.",
            rows: [["costo", "Costovertebral joints", "Costovertebral joints and visualised posterior ribs are normal."]],
            soft: "Paravertebral soft tissues are normal.",
        }),
        ctSpine("ct-lspine", "CT Lumbosacral Spine", "lumbosacral", {
            alignment: "Lumbar lordosis and vertebral alignment are normal. No spondylolysis or listhesis.",
            rows: [["si", "Sacrum & sacroiliac joints", "Sacrum and visualised sacroiliac joints are normal."]],
            soft: "Paraspinal and psoas muscles are normal.",
        }),
        C("ct-pelvis", "CT Pelvis (Bony) with 3D", { views: ["Plain + 3D"], lat: true },
            "Thin axial CT sections of the bony pelvis with multiplanar and 3D volume-rendered reconstructions.", [
                ["pelvis", "Pelvic bones", "Iliac bones, ischium and pubic rami are intact. No fracture or destructive lesion."],
                ["acetabulum", "Acetabula", "Anterior and posterior columns and walls of both acetabula are intact."],
                ["hips", "Hip joints", "Femoral heads are normally located and normal in contour. No intra-articular fragment."],
                ["sacrum", "Sacrum, SI joints & symphysis", "Sacrum is intact. Sacroiliac joints and pubic symphysis are not widened."],
                ["soft", "Soft tissues", "No pelvic haematoma. Muscles are normal."],
            ], "No fracture or significant bony abnormality is seen in the pelvis."),
        C("ct-angio-brain", "CT Angiography Brain", { views: ["Arterial phase"] },
            `CT angiography of the intracranial arteries${ANGIO}`, [
                ["ica", "Internal carotid arteries", "Intracranial segments of both internal carotid arteries are normal in calibre."],
                ["anterior", "Anterior & middle cerebral arteries", "Both anterior and middle cerebral arteries and their visualised branches are normal. No stenosis or occlusion."],
                ["posterior", "Vertebrobasilar system", "Vertebral, basilar and posterior cerebral arteries are normal."],
                ["aneurysm", "Aneurysm / malformation", "No aneurysm or arteriovenous malformation is seen."],
                ["brain", "Brain", "Visualised brain parenchyma is normal."],
            ], "Normal CT angiogram of the intracranial arteries."),
        C("ct-venography", "CT Venography Brain", { views: ["Venous phase"] },
            "CT venography of the brain after intravenous iodinated contrast with MPR and MIP reconstructions.", [
                ["superficial", "Dural venous sinuses", "Superior sagittal, transverse and sigmoid sinuses opacify normally. No filling defect."],
                ["deep", "Deep venous system", "Straight sinus, vein of Galen and internal cerebral veins are patent."],
                ["cortical", "Cortical veins & jugular bulbs", "Visualised cortical veins and jugular bulbs are patent."],
                ["brain", "Brain", "No venous infarct or haemorrhage."],
            ], "Normal CT venogram. No evidence of cerebral venous sinus thrombosis."),
        C("ct-angio-peripheral", "CT Peripheral Angiography (Lower Limbs)", { views: ["Arterial phase"] },
            `CT angiography from the infrarenal aorta to the feet${ANGIO}`, [
                ["aortoiliac", "Aortoiliac segment", "Infrarenal aorta and common, external and internal iliac arteries are normal in calibre. No stenosis or aneurysm."],
                ["right", "Right lower limb", "Common femoral, deep femoral, superficial femoral and popliteal arteries are normal. Three-vessel run-off to the foot."],
                ["left", "Left lower limb", "Common femoral, deep femoral, superficial femoral and popliteal arteries are normal. Three-vessel run-off to the foot."],
                ["others", "Other findings", "Visualised soft tissues and bones are normal."],
            ], "Normal CT angiogram of both lower limbs."),
        C("ct-angio-renal", "CT Renal Angiography", { views: ["Arterial phase", "Arterial + Venous phase"] },
            `CT angiography of the renal arteries${ANGIO}`, [
                ["aorta", "Abdominal aorta", "Abdominal aorta is normal in calibre. No plaque or aneurysm."],
                ["right", "Right renal artery", "Single right renal artery, normal in origin and calibre. No stenosis."],
                ["left", "Left renal artery", "Single left renal artery, normal in origin and calibre. No stenosis."],
                ["veins", "Renal veins", "Visualised renal veins are normal."],
                ["kidneys", "Kidneys & adrenals", "Both kidneys are normal in size with symmetrical enhancement. Adrenals are normal."],
            ], "Normal CT renal angiogram. No renal artery stenosis."),
        C("ct-aortogram", "CT Aortogram", { views: ["Arterial phase", "Arterial + Venous phase"] },
            `CT angiography of the aorta${ANGIO}`, [
                ["thoracic", "Thoracic aorta", "Aortic root, ascending aorta, arch and descending thoracic aorta are normal in calibre where included. No dissection, aneurysm or intramural haematoma.", {
                    measurements: [
                        m("ascAo", "Ascending aorta", "mm", { group: "Aorta", decimals: 0 }),
                        m("descAo", "Descending thoracic aorta", "mm", { group: "Aorta", decimals: 0 }),
                        m("abdAo", "Infrarenal abdominal aorta", "mm", { group: "Aorta", max: 30, normal: "< 30 mm", decimals: 0 }),
                    ],
                }],
                ["arch", "Arch vessels", "Arch vessels are patent where included."],
                ["abdominal", "Abdominal aorta", "Abdominal aorta is normal in calibre where included. No aneurysm, thrombus or dissection."],
                ["branches", "Visceral & iliac branches", "Coeliac, superior mesenteric, renal and iliac arteries are patent where included."],
                ["others", "Other findings", "Visualised lungs and solid organs are unremarkable."],
            ], "Normal CT aortogram. No aneurysm or dissection."),
        C("ct-calcium", "CT Calcium Score", { views: ["Calcium score (plain)"] },
            "ECG-gated non-contrast CT of the heart for coronary calcium scoring (Agatston method).", [
                ["calcium", "Coronary calcium", "No coronary artery calcification.", {
                    measurements: [
                        m("cacLm", "Left main", "", { group: "Agatston score", decimals: 0 }),
                        m("cacLad", "LAD", "", { group: "Agatston score", decimals: 0 }),
                        m("cacLcx", "LCx", "", { group: "Agatston score", decimals: 0 }),
                        m("cacRca", "RCA", "", { group: "Agatston score", decimals: 0 }),
                        m("cac", "Total Agatston score", "", { group: "Agatston score", max: 0, normal: "0 (1-99 mild, 100-399 moderate, >= 400 severe)", decimals: 0, calc: { type: "sum", inputs: ["cacLm", "cacLad", "cacLcx", "cacRca"] } }),
                    ],
                }],
                ["cardiac", "Heart & pericardium", "Heart is normal in size. No pericardial effusion or calcification."],
                ["extra", "Extracardiac findings", "Visualised lungs and mediastinum are unremarkable."],
                note("limitation", "Note", "A calcium score does not assess non-calcified plaque or luminal narrowing."),
            ], "No coronary artery calcification (total Agatston score 0)."),
    ];

    /* ================================================================== MRI */
    const P = ["Plain", "Plain + Contrast"];
    const JOINT_SEQ = "T1, T2 / PD fat-sat in three planes";
    const mri = (region, seq) => `Multiplanar multisequence MRI of the ${region} (${seq}).`;
    const discTable = (levels) => ({
        key: "discs",
        title: "Intervertebral discs",
        role: "findings",
        kind: "text",
        normalText: `<table><thead><tr><th>Level</th><th>Disc</th><th>Canal</th><th>Neural foramina</th></tr></thead><tbody>${levels
            .map((l) => `<tr><td>${l}</td><td>Normal</td><td>Adequate</td><td>Adequate</td></tr>`)
            .join("")}</tbody></table>`,
        hideIfEmpty: true,
    });
    const mrSpine = (key, name, region, { alignment, cord, levels, rows = [] }) =>
        M(key, name, { views: P }, mri(`${region} spine`, "sagittal T1, T2, STIR and axial T2"), [
            ["alignment", "Alignment", alignment],
            ["bodies", "Vertebral bodies", "Vertebral bodies are normal in height and marrow signal. No fracture, marrow oedema or destructive lesion."],
            discTable(levels),
            ["cord", cord[0], cord[1]],
            ["facets", "Facet joints & ligaments", "Facet joints and ligamentum flavum are normal."],
            ...rows,
            ["paraspinal", "Paraspinal soft tissues", "Pre- and paraspinal soft tissues are normal."],
        ], `No significant abnormality is seen on MRI of the ${region} spine.`);
    const MRI = [
        mrSpine("mri-cspine", "MRI Cervical Spine", "cervical", {
            alignment: "Cervical lordosis is maintained. Vertebral alignment is normal.",
            levels: ["C2-3", "C3-4", "C4-5", "C5-6", "C6-7", "C7-T1"],
            cord: ["Spinal cord", "Cervical cord is normal in calibre and signal. No cord compression or myelomalacia."],
            rows: [["cvj", "Craniovertebral junction", "Craniovertebral junction is normal. Cerebellar tonsils are normally placed."]],
        }),
        mrSpine("mri-dspine", "MRI Dorsal Spine", "dorsal", {
            alignment: "Dorsal kyphosis is maintained. Vertebral alignment is normal.",
            levels: ["D1-2 to D4-5", "D5-6 to D8-9", "D9-10 to D12-L1"],
            cord: ["Spinal cord", "Dorsal cord is normal in calibre and signal. No cord compression."],
        }),
        mrSpine("mri-lspine", "MRI Lumbosacral Spine", "lumbosacral", {
            alignment: "Lumbar lordosis is maintained. No listhesis.",
            levels: ["L1-2", "L2-3", "L3-4", "L4-5", "L5-S1"],
            cord: ["Conus & cauda equina", "Conus medullaris ends at a normal level and shows normal signal. Cauda equina nerve roots are normal."],
            rows: [["si", "Sacroiliac joints", "Visualised sacroiliac joints are normal."]],
        }),
        M("mri-brain-contrast", "MRI Brain (Plain & Contrast)", { views: ["Plain + Contrast"], compare: true },
            mri("brain", "T1, T2, FLAIR, DWI / ADC, SWI and post-gadolinium T1"), [
                ["parenchyma", "Brain parenchyma", "Normal grey-white matter signal and differentiation. No focal lesion, infarct, haemorrhage or diffusion restriction."],
                ["enhancement", "Post-contrast study", "No abnormal parenchymal, meningeal or cranial nerve enhancement."],
                ["ventricles", "Ventricles & extra-axial spaces", "Ventricles, sulci and cisterns are normal for age. No extra-axial collection."],
                ["midline", "Midline & posterior fossa", "Corpus callosum, pituitary, brainstem and cerebellum are normal. Cerebellar tonsils are normally placed."],
                ["vessels", "Vessels", "Major arterial flow voids are maintained. Dural venous sinuses enhance normally."],
                ["others", "Orbits, sinuses & mastoids", "Visualised orbits, paranasal sinuses and mastoids are normal."],
            ], "No significant intracranial abnormality is seen on plain and contrast MRI."),
        M("mri-brain-epilepsy", "MRI Brain (Epilepsy Protocol)", { views: P, compare: true },
            mri("brain", "T1, T2, FLAIR, DWI, SWI, 3D T1 and thin coronal oblique T2 / FLAIR through the hippocampi"), [
                ["hippocampi", "Hippocampi & temporal lobes", "Both hippocampi are symmetrical with normal volume, signal and internal architecture. No mesial temporal sclerosis."],
                ["cortex", "Cerebral cortex", "No cortical dysplasia, heterotopia, polymicrogyria or gliosis is seen."],
                ["parenchyma", "Brain parenchyma", "No focal lesion, infarct, haemorrhage or diffusion restriction. No abnormal susceptibility focus."],
                ["ventricles", "Ventricles & extra-axial spaces", "Ventricles, sulci and cisterns are normal for age."],
                ["posterior", "Midline & posterior fossa", "Corpus callosum, brainstem and cerebellum are normal."],
            ], "No epileptogenic structural lesion is seen on MRI."),
        M("mri-mra", "MRI Brain with MR Angiography", { views: ["MRA (TOF)"], compare: true },
            "Multisequence MRI of the brain with 3D time-of-flight MR angiography and MIP reconstructions.", [
                ["brain", "Brain", "Brain parenchyma is normal in signal. No infarct, haemorrhage or diffusion restriction."],
                ["ica", "Internal carotid arteries", "Intracranial internal carotid arteries show normal flow signal."],
                ["anterior", "Anterior & middle cerebral arteries", "Both anterior and middle cerebral arteries are normal. No stenosis or occlusion."],
                ["posterior", "Vertebrobasilar system", "Vertebral, basilar and posterior cerebral arteries are normal."],
                ["aneurysm", "Aneurysm / malformation", "No aneurysm or vascular malformation is seen."],
            ], "Normal MRI of the brain and MR angiogram of the intracranial arteries."),
        M("mri-mrv", "MRI Brain with MR Venography", { views: ["MRV"], compare: true },
            "Multisequence MRI of the brain with MR venography and MIP reconstructions.", [
                ["brain", "Brain", "Brain parenchyma is normal in signal. No venous infarct, haemorrhage or diffusion restriction."],
                ["superficial", "Dural venous sinuses", "Superior sagittal, transverse and sigmoid sinuses show normal flow signal. No thrombosis."],
                ["deep", "Deep venous system", "Straight sinus, vein of Galen and internal cerebral veins are normal."],
                ["jugular", "Jugular veins", "Visualised internal jugular veins are patent."],
            ], "Normal MRI of the brain and MR venogram. No cerebral venous thrombosis."),
        M("mri-orbit", "MRI Orbits", { views: P, lat: true },
            mri("orbits", "thin T1, T2 and fat-suppressed sequences"), [
                ["globes", "Globes", "Both globes are normal in size, shape and signal."],
                ["nerve", "Optic nerves & chiasm", "Both optic nerves and the optic chiasm are normal in calibre and signal."],
                ["muscles", "Extraocular muscles", "Extraocular muscles are normal in size and signal."],
                ["fat", "Orbital fat & apices", "Retrobulbar fat and orbital apices are normal. No mass."],
                ["lacrimal", "Lacrimal glands", "Both lacrimal glands are normal."],
                ["brain", "Cavernous sinuses & brain", "Cavernous sinuses and visualised brain are normal."],
            ], "No significant abnormality is seen on MRI of the orbits."),
        M("mri-iam", "MRI IAM / CP Angle", { views: P },
            mri("internal auditory canals", "3D heavily T2-weighted, T1 and T2 sequences with routine brain screening"), [
                ["nerves", "VII - VIII nerve complexes", "Facial and vestibulocochlear nerves are normal in calibre on both sides. No mass."],
                ["iac", "Internal auditory canals", "Both internal auditory canals are normal and symmetrical."],
                ["cpa", "Cerebellopontine angles", "Both cerebellopontine angle cisterns are clear."],
                ["inner", "Inner ears", "Cochlea, vestibule and semicircular canals show normal fluid signal on both sides."],
                ["mastoid", "Middle ears & mastoids", "No fluid signal in the middle ears or mastoids."],
                ["brain", "Brainstem & brain", "Brainstem, cerebellum and visualised brain are normal."],
            ], "No vestibular schwannoma or other cerebellopontine angle lesion is seen."),
        M("mri-neck", "MRI Neck (Soft Tissue)", { views: P, compare: true },
            mri("neck", "T1, T2, STIR and DWI"), [
                ["aerodigestive", "Pharynx, oral cavity & larynx", "Nasopharynx, oral cavity, oropharynx, hypopharynx and larynx are normal."],
                ["glands", "Salivary & thyroid glands", "Parotid, submandibular and thyroid glands are normal."],
                ["nodes", "Lymph nodes", "No significantly enlarged or necrotic cervical lymph node."],
                ["spaces", "Deep neck spaces", "No mass or collection in the deep neck spaces."],
                ["vessels", "Vessels", "Carotid and jugular flow voids are normal."],
                ["bones", "Bones & muscles", "Visualised marrow signal and muscles are normal."],
            ], "No significant abnormality is seen on MRI of the neck."),
        M("mri-mru", "MR Urography", { views: P },
            "Heavily T2-weighted MR urography with routine T1, T2 and DWI sequences of the abdomen and pelvis.", [
                ["kidneys", "Kidneys", "Both kidneys are normal in size, position and signal. No mass."],
                ["pcs", "Pelvicalyceal systems", "Both pelvicalyceal systems are not dilated. No filling defect."],
                ["ureters", "Ureters", "Both ureters are normal in course and calibre. No stricture."],
                ["bladder", "Urinary bladder", "Urinary bladder is normal in outline and wall thickness."],
                ["others", "Other findings", "Visualised abdominal and pelvic organs are unremarkable."],
                note("limitation", "Note", "Small urinary calculi may not be visible on MRI."),
            ], "Normal MR urogram. No hydronephrosis or obstruction."),
        M("mri-enterography", "MR Enterography", { views: ["Plain + Contrast"] },
            "MR enterography after oral contrast with T2, balanced, DWI and post-gadolinium T1 sequences.", [
                ["distension", "Bowel distension", "Small bowel distension is satisfactory."],
                ["smallbowel", "Jejunum & ileum", "Jejunal and ileal loops are normal in calibre, wall thickness and enhancement. No stricture or diffusion restriction."],
                ["ic", "Terminal ileum & ileocaecal junction", "Terminal ileum and ileocaecal junction are normal."],
                ["colon", "Colon", "Visualised colon is normal."],
                ["mesentery", "Mesentery & complications", "No fistula, abscess, mesenteric oedema or significant lymphadenopathy."],
                ["others", "Other findings", "Visualised solid organs are normal."],
            ], "Normal MR enterography. No evidence of active small bowel inflammation."),
        M("mri-cardiac", "Cardiac MRI", { views: ["Plain + Contrast", "Plain"], compare: true },
            "ECG-gated cardiac MRI with cine, T2 / STIR, first-pass perfusion and late gadolinium enhancement sequences.", [
                ["lv", "Left ventricle", "Left ventricle is normal in size, wall thickness and systolic function. No regional wall motion abnormality.", {
                    measurements: [
                        m("lvef", "LV ejection fraction", "%", { group: "Left ventricle", decimals: 0 }),
                        m("lvedvi", "LV end-diastolic volume index", "ml/m²", { group: "Left ventricle", decimals: 0 }),
                        m("lvmi", "LV mass index", "g/m²", { group: "Left ventricle", decimals: 0 }),
                    ],
                }],
                ["rv", "Right ventricle", "Right ventricle is normal in size and systolic function.", { measurements: [m("rvef", "RV ejection fraction", "%", { group: "Right ventricle", decimals: 0 })] }],
                ["atria", "Atria & septa", "Both atria are normal in size. Interatrial and interventricular septa are intact."],
                ["valves", "Valves", "No significant valvular stenosis or regurgitation is seen on cine images."],
                ["tissue", "Myocardial oedema & perfusion", "No myocardial oedema or resting perfusion defect."],
                ["lge", "Late gadolinium enhancement", "No late gadolinium enhancement to suggest scar or fibrosis."],
                ["pericardium", "Pericardium & great vessels", "Pericardium is normal. No effusion. Great vessels are normal in calibre."],
            ], "Normal cardiac MRI. Normal biventricular systolic function. No myocardial scar."),
        M("mri-whole-body", "MRI Whole Body (Screening)", { views: ["Plain"], compare: true },
            "Whole-body MRI with coronal T1, STIR and diffusion-weighted sequences.", [
                ["brain", "Head & neck", "Visualised brain and neck are normal. No significant cervical lymphadenopathy."],
                ["chest", "Chest", "No mediastinal mass or lymphadenopathy. No pleural effusion."],
                ["abdomen", "Abdomen & pelvis", "Liver, spleen, pancreas, kidneys and visualised pelvic organs are normal. No lymphadenopathy or free fluid."],
                ["marrow", "Bone marrow", "Marrow signal of the spine, pelvis and visualised long bones is normal. No focal marrow lesion."],
                ["soft", "Soft tissues", "No soft-tissue mass. No abnormal focus of diffusion restriction."],
                note("limitation", "Note", "Small lung nodules and small lesions of hollow viscera may not be detected on whole-body MRI."),
            ], "No significant abnormality is seen on screening whole-body MRI."),
        M("mri-si", "MRI Sacroiliac Joints", { views: P },
            mri("sacroiliac joints", "semi-coronal and axial T1 and STIR"), [
                ["right", "Right sacroiliac joint", "No subchondral marrow oedema, erosion, fatty change, sclerosis or ankylosis."],
                ["left", "Left sacroiliac joint", "No subchondral marrow oedema, erosion, fatty change, sclerosis or ankylosis."],
                ["entheses", "Entheses & soft tissues", "No enthesitis, capsulitis or soft-tissue collection."],
                ["others", "Visualised spine & pelvis", "Visualised lower lumbar spine and pelvic bones are normal."],
            ], "No MRI evidence of active or chronic sacroiliitis."),
        M("mri-hips", "MRI Both Hips", { views: P },
            mri("both hips", "coronal and axial T1, T2 and STIR"), [
                ["right", "Right hip", "Femoral head is normal in contour and marrow signal. No avascular necrosis, fracture or marrow oedema. Joint space is maintained with no effusion."],
                ["left", "Left hip", "Femoral head is normal in contour and marrow signal. No avascular necrosis, fracture or marrow oedema. Joint space is maintained with no effusion."],
                ["labrum", "Acetabula & labra", "Acetabula are normal. No obvious labral tear on this study."],
                ["muscles", "Muscles, tendons & bursae", "Gluteal, iliopsoas and hamstring tendons are intact. No bursitis."],
                ["pelvis", "Visualised pelvis", "Visualised pelvic bones and sacroiliac joints are normal."],
            ], "Normal MRI of both hips. No avascular necrosis."),
        M("mri-ankle", "MRI Ankle / Foot", { views: P, lat: true },
            mri("ankle and foot", JOINT_SEQ), [
                ["bones", "Bones & marrow", "Normal marrow signal. No fracture, stress reaction or osteochondral lesion of the talar dome."],
                ["lateral", "Lateral ligaments", "Anterior talofibular, calcaneofibular and posterior talofibular ligaments are intact."],
                ["medial", "Deltoid ligament & syndesmosis", "Deltoid ligament and syndesmotic ligaments are intact."],
                ["tendons", "Tendons", "Achilles, peroneal, flexor and extensor tendons are intact. No tenosynovitis."],
                ["fascia", "Plantar fascia", "Plantar fascia is normal in thickness and signal."],
                ["joints", "Joints & soft tissues", "No significant joint effusion. Soft tissues are normal."],
            ], "No significant abnormality is seen on MRI of the ankle and foot."),
        M("mri-wrist", "MRI Wrist / Hand", { views: P, lat: true },
            mri("wrist and hand", JOINT_SEQ), [
                ["bones", "Bones & marrow", "Carpal bones, distal radius and ulna and visualised metacarpals show normal marrow signal. No fracture or avascular necrosis."],
                ["tfcc", "Triangular fibrocartilage complex", "Triangular fibrocartilage complex is intact."],
                ["ligaments", "Intercarpal ligaments", "Scapholunate and lunotriquetral ligaments are intact."],
                ["tendons", "Tendons", "Flexor and extensor tendons are intact. No tenosynovitis."],
                ["tunnel", "Carpal tunnel", "Median nerve is normal in size and signal. No mass in the carpal tunnel."],
                ["joints", "Joints & soft tissues", "No joint effusion, synovitis, erosion or ganglion."],
            ], "No significant abnormality is seen on MRI of the wrist and hand."),
        M("mri-elbow", "MRI Elbow", { views: P, lat: true },
            mri("elbow", JOINT_SEQ), [
                ["bones", "Bones & cartilage", "Normal marrow signal. No fracture or osteochondral lesion."],
                ["collaterals", "Collateral ligaments", "Ulnar and radial collateral ligament complexes are intact."],
                ["origins", "Common flexor & extensor origins", "Common extensor and common flexor tendon origins are normal. No epicondylitis."],
                ["tendons", "Biceps & triceps tendons", "Distal biceps, brachialis and triceps tendons are intact."],
                ["nerves", "Nerves", "Ulnar nerve is normal in the cubital tunnel."],
                ["joint", "Joint & soft tissues", "No joint effusion or loose body. Soft tissues are normal."],
            ], "No significant abnormality is seen on MRI of the elbow."),
        M("mri-limb", "MRI Thigh / Leg / Arm (Soft Tissue)", { views: P, lat: true },
            mri("limb", "T1, T2 and STIR in axial and longitudinal planes"), [
                ["region", "Region examined", "", filled("___.")],
                ["muscles", "Muscles", "Muscles are normal in bulk and signal. No tear, oedema, mass or fatty atrophy."],
                ["soft", "Subcutaneous tissue & fascia", "Subcutaneous tissue and fascial planes are normal. No collection."],
                ["bones", "Bones", "Marrow signal and cortex of the visualised bones are normal."],
                ["nv", "Neurovascular bundle", "Neurovascular bundles are normal."],
            ], "No significant abnormality is seen on MRI of the region examined."),
    ];

    /* ============================================================ MAMMOGRAPHY */
    const MAMMO = [
        make("MAMMO")("mammo-single", "Mammography (Single Breast)", { views: ["CC + MLO (single side)", "Spot compression", "Magnification"], lat: true, compare: true, techTitle: "View(s)" },
            "Digital mammography of one breast in craniocaudal and mediolateral oblique projections.", [
                ["composition", "Breast composition", "", filled("ACR breast density category: ___.")],
                ["breast", "Breast", "No suspicious mass, architectural distortion, asymmetry or suspicious calcification in the breast examined."],
                ["skin", "Skin, nipple & axilla", "Skin and nipple-areolar complex are normal. No suspicious axillary lymph node on the side examined."],
                birads(),
                note("screening", "Note", "A negative mammogram does not exclude cancer; a palpable lump needs clinical and ultrasound correlation."),
            ], "No mammographic evidence of malignancy in the breast examined. BI-RADS 1: Negative."),
    ];

    /* ======================================================= NUCLEAR MEDICINE */
    const dose = (agent, dosage, delay) => filled(`${agent}. Dose: ___ ${dosage}. Imaging: ${delay}.`);
    const admin = (agent, dosage, delay) => ["dose", "Radiopharmaceutical", "", dose(agent, dosage, delay)];
    const OTHER = [
        N("nm-petct", "PET-CT Whole Body (FDG)", { compare: true },
            "Whole-body PET-CT was acquired from the vertex to mid-thigh after intravenous F-18 FDG, with CT for attenuation correction and localisation.", [
                ["dose", "Radiopharmaceutical", "", filled("F-18 FDG dose: ___ mCi. Blood glucose: ___ mg/dl. Uptake time: ___ minutes.")],
                ["head", "Head & neck", "Physiological FDG uptake in the brain. No FDG-avid lesion or lymph node in the neck."],
                ["chest", "Chest", "No FDG-avid lung nodule, mediastinal or hilar lymph node. No pleural effusion."],
                ["abdomen", "Abdomen & pelvis", "Physiological uptake in the liver, spleen, bowel and urinary tract. No FDG-avid focal lesion or lymph node."],
                ["bones", "Musculoskeletal system", "No abnormal FDG uptake in the visualised skeleton."],
                ["suv", "Reference uptake", "", { measurements: [m("suvLiver", "Liver SUVmean", "", { group: "Reference", decimals: 1 }), m("suvBlood", "Mediastinal blood pool SUVmean", "", { group: "Reference", decimals: 1 })] }],
            ], "No FDG-avid lesion is seen to suggest metabolically active disease."),
        N("nm-bone", "Bone Scan (Whole Body)", { compare: true },
            "Anterior and posterior whole-body planar images were acquired after intravenous Tc-99m MDP, with spot views as required.", [
                admin("Tc-99m MDP", "mCi", "about 3 hours after injection"),
                ["skull", "Skull & spine", "Uniform physiological tracer uptake in the skull and spine."],
                ["thorax", "Ribs, sternum & shoulder girdles", "No abnormal focal uptake."],
                ["pelvis", "Pelvis & hips", "Symmetrical physiological uptake."],
                ["limbs", "Limbs", "No abnormal focal uptake in the long bones or joints."],
                ["renal", "Kidneys & bladder", "Both kidneys and the urinary bladder show physiological tracer excretion."],
            ], "No scintigraphic evidence of osteoblastic skeletal metastasis."),
        N("nm-thyroid", "Thyroid Scan (Tc-99m)", { compare: true },
            "Anterior and oblique pinhole / planar images of the neck were acquired after intravenous Tc-99m pertechnetate.", [
                admin("Tc-99m pertechnetate", "mCi", "about 20 minutes after injection"),
                ["gland", "Thyroid gland", "Both lobes are normal in size and position with uniform tracer distribution. No hot or cold nodule."],
                ["uptake", "Tracer uptake", "Tracer uptake is within normal limits.", { measurements: [m("tcUptake", "Tc-99m uptake", "%", { group: "Uptake", normal: "Use the reference range of the centre" })] }],
                ["ectopic", "Ectopic tissue", "No ectopic or retrosternal functioning thyroid tissue."],
            ], "Normal thyroid scintigraphy."),
        N("nm-dtpa", "DTPA Renal Scan (GFR)", { compare: true },
            "Dynamic posterior renal images were acquired after intravenous Tc-99m DTPA, with diuretic given as per protocol.", [
                admin("Tc-99m DTPA", "mCi", "dynamic acquisition"),
                ["right", "Right kidney", "Normal perfusion, cortical uptake and drainage.", {
                    measurements: [
                        m("rSplit", "Right split function", "%", { group: "Right", min: 45, max: 55, normal: "45 - 55 %" }),
                        m("rGfr", "Right GFR", "ml/min", { group: "Right" }),
                        m("rTmax", "Right T max", "min", { group: "Right" }),
                        m("rThalf", "Right T 1/2 (post diuretic)", "min", { group: "Right", max: 10, normal: "< 10 min (> 20 min suggests obstruction)" }),
                    ],
                }],
                ["left", "Left kidney", "Normal perfusion, cortical uptake and drainage.", {
                    measurements: [
                        m("lSplit", "Left split function", "%", { group: "Left", min: 45, max: 55, normal: "45 - 55 %" }),
                        m("lGfr", "Left GFR", "ml/min", { group: "Left" }),
                        m("lTmax", "Left T max", "min", { group: "Left" }),
                        m("lThalf", "Left T 1/2 (post diuretic)", "min", { group: "Left", max: 10, normal: "< 10 min (> 20 min suggests obstruction)" }),
                    ],
                }],
                ["total", "Total GFR", "", { measurements: [m("tGfr", "Total GFR", "ml/min", { group: "Total", normal: "Varies with age", calc: { type: "sum", inputs: ["rGfr", "lGfr"] } })] }],
                ["bladder", "Bladder", "Tracer is seen in the urinary bladder."],
            ], "Normal renal function and drainage on both sides. No scintigraphic evidence of obstruction."),
        N("nm-dmsa", "DMSA Renal Cortical Scan", { compare: true },
            "Anterior, posterior and posterior oblique static renal images were acquired after intravenous Tc-99m DMSA.", [
                admin("Tc-99m DMSA", "mCi", "about 2 - 3 hours after injection"),
                ["right", "Right kidney", "Normal in size, shape and position with uniform cortical uptake. No photopenic defect.", { measurements: [m("rDmsa", "Right split function", "%", { group: "Split function", min: 45, max: 55, normal: "45 - 55 %" })] }],
                ["left", "Left kidney", "Normal in size, shape and position with uniform cortical uptake. No photopenic defect.", { measurements: [m("lDmsa", "Left split function", "%", { group: "Split function", min: 45, max: 55, normal: "45 - 55 %" })] }],
                ["ectopic", "Ectopic tissue", "No ectopic functioning renal tissue."],
            ], "Normal DMSA scan. No renal cortical scarring."),
        N("nm-hida", "HIDA Scan (Hepatobiliary)", { compare: true },
            "Dynamic anterior images of the upper abdomen followed by static images were acquired after intravenous Tc-99m labelled iminodiacetic acid derivative.", [
                admin("Tc-99m IDA derivative", "mCi", "dynamic and delayed images"),
                ["liver", "Hepatic uptake", "Prompt and uniform tracer uptake by the liver with normal blood pool clearance."],
                ["ducts", "Bile ducts", "Bile ducts are visualised normally. No hold-up of tracer."],
                ["gb", "Gall bladder", "Gall bladder is visualised within one hour.", { measurements: [m("gbef", "Gall bladder ejection fraction", "%", { group: "Function", min: 38, normal: ">= 38 % (sincalide, 60-min infusion)", decimals: 0 })] }],
                ["bowel", "Bowel activity", "Tracer is seen in the bowel within one hour."],
                ["leak", "Bile leak", "No extrabiliary tracer to suggest a bile leak."],
            ], "Normal hepatobiliary scintigraphy. Patent cystic duct and common bile duct."),
    ];

    return { XRAY, USG, CT, MRI, MAMMO, OTHER };
}
