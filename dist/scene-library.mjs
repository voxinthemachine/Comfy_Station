// Pure, zero-dependency scene library and coordinated Holiday Scene Packs.
// Shared by Creator Mode, Power Mode Quick Scene, and the Guided Character Wizard.
// Every prompt entry is pronoun-neutral, identity-neutral, commercially clean,
// and strictly isolated to its slot (wardrobe, pose, props, setting, lighting, expression).

export const SCENE_SLOTS = {
  wardrobe: {
    id: "wardrobe",
    label: "Outfit / Wardrobe",
    shortLabel: "Outfit",
    description: "Clothing, footwear, and wearable accessories only.",
    allowAppend: true,
    categories: ["Everyday", "Fantasy", "Cozy", "Formal", "Sci-Fi", "Holiday"],
  },
  pose: {
    id: "pose",
    label: "Pose & Action",
    shortLabel: "Pose",
    description: "Body posture, movement, and camera stance.",
    allowAppend: true,
    categories: ["Casual", "Portrait", "Action", "Cozy", "Social", "Holiday"],
  },
  props: {
    id: "props",
    label: "Held Items & Props",
    shortLabel: "Props",
    description: "Objects held in hands or carried gear.",
    allowAppend: false,
    categories: ["Everyday", "Fantasy", "Cozy", "Creative", "Sci-Fi", "Holiday"],
  },
  setting: {
    id: "setting",
    label: "Setting & Background",
    shortLabel: "Setting",
    description: "Environment, scenery, and location around the character.",
    allowAppend: true,
    categories: ["Cozy", "Nature", "Urban", "Fantasy", "Sci-Fi", "Holiday"],
  },
  lighting: {
    id: "lighting",
    label: "Lighting & Mood",
    shortLabel: "Lighting",
    description: "Light source, time of day, and color atmosphere.",
    allowAppend: false,
    categories: ["Daytime", "Golden & Sky", "Night & Warm", "Stylized", "Holiday"],
  },
  expression: {
    id: "expression",
    label: "Facial Expression",
    shortLabel: "Expression",
    description: "Mood and facial expression inserted into {expression}.",
    allowAppend: true,
    categories: ["Warm", "Playful", "Focused", "Emotional", "Festive"],
  },
};

export const SCENE_LIBRARY = {
  wardrobe: [
    // Everyday (6)
    {
      id: "w_everyday_knit_jeans",
      label: "Knit Sweater & Jeans",
      category: "Everyday",
      tags: ["casual", "modern", "denim", "sweater"],
      prompt:
        "Relaxed cream cable-knit sweater, straight-leg blue denim jeans, brown leather belt, cuffed lace-up ankle boots.",
    },
    {
      id: "w_everyday_trench",
      label: "Classic Trench Coat",
      category: "Everyday",
      tags: ["city", "autumn", "modern", "coat"],
      prompt:
        "Tailored beige double-breasted trench coat worn open over a fitted black turtleneck, charcoal slim trousers, polished dark leather boots.",
    },
    {
      id: "w_everyday_hoodie",
      label: "Streetwear Hoodie & Joggers",
      category: "Everyday",
      tags: ["casual", "urban", "relaxed", "sneakers"],
      prompt:
        "Oversized slate-gray pullover hoodie, black cargo joggers with subtle strap details, crisp white high-top sneakers.",
    },
    {
      id: "w_everyday_sundress",
      label: "Summer Linen Sundress",
      category: "Everyday",
      tags: ["warm", "breezy", "casual", "dress"],
      prompt:
        "Sleeveless sage-green linen midi sundress with a tied waist sash, woven leather belt detail, tan strappy flat sandals.",
    },
    {
      id: "w_everyday_denim_jacket",
      label: "Denim Jacket & Tee",
      category: "Everyday",
      tags: ["casual", "classic", "modern", "layers"],
      prompt:
        "Fitted indigo denim jacket with rolled cuffs over a plain white cotton tee, olive chinos, worn brown canvas sneakers.",
    },
    {
      id: "w_everyday_cardigan_skirt",
      label: "Pleated Skirt & Cardigan",
      category: "Everyday",
      tags: ["smart casual", "modern", "skirt", "layers"],
      prompt:
        "Soft oatmeal button-up cardigan over a crisp collared shirt, navy pleated midi skirt, dark tights, classic leather loafers.",
    },
    // Fantasy (6)
    {
      id: "w_fantasy_ranger_tunic",
      label: "Ranger Travel Tunic",
      category: "Fantasy",
      tags: ["adventure", "medieval", "scout", "leather"],
      prompt:
        "Forest-green wool ranger tunic laced at the collar, dark brown leather harness and utility belt, fitted riding trousers, sturdy knee-high leather boots.",
    },
    {
      id: "w_fantasy_hooded_cloak",
      label: "Hooded Cloak & Brigandine",
      category: "Fantasy",
      tags: ["travel", "cloak", "medieval", "armor"],
      prompt:
        "Weathered charcoal wool hooded cloak fastened with a brass clasp over a dark leather brigandine vest, linen undersleeves, dark breeches, tall buckled boots.",
    },
    {
      id: "w_fantasy_scholar_robes",
      label: "Scholar Robes",
      category: "Fantasy",
      tags: ["mage", "academy", "layered", "robes"],
      prompt:
        "Deep navy layered scholar robes trimmed with subtle bronze embroidery, wide woven waist sash, fitted cream undershirt, laced leather shoes.",
    },
    {
      id: "w_fantasy_tavern_casual",
      label: "Tavern Off-Duty Outfit",
      category: "Fantasy",
      tags: ["casual", "medieval", "village", "linen"],
      prompt:
        "Billowy off-white linen shirt with rolled sleeves, laced dark leather bodice vest, burgundy wool skirt or trousers, soft cuffed leather boots.",
    },
    {
      id: "w_fantasy_knight_surcoat",
      label: "Knightly Surcoat & Plate",
      category: "Fantasy",
      tags: ["armor", "noble", "combat", "paladin"],
      prompt:
        "Polished steel shoulder pauldrons and bracers over a dark padded gambeson, royal-blue cloth surcoat with silver trim, armored greaves and sabatons.",
    },
    {
      id: "w_fantasy_merchant_vest",
      label: "Guild Merchant Attire",
      category: "Fantasy",
      tags: ["noble", "renaissance", "city", "velvet"],
      prompt:
        "Plum velvet tailored vest with brass buttons over a ruffled ivory shirt, wide leather sash belt, dark tailored trousers, polished riding boots.",
    },
    // Cozy (4)
    {
      id: "w_cozy_flannel_scarf",
      label: "Flannel & Knit Scarf",
      category: "Cozy",
      tags: ["autumn", "warm", "casual", "layers"],
      prompt:
        "Warm rust-and-cream plaid flannel overshirt layered over a charcoal knit top, chunky knit scarf, dark corduroy pants, suede lace-up boots.",
    },
    {
      id: "w_cozy_apron_barista",
      label: "Cafe Apron & Sweater",
      category: "Cozy",
      tags: ["cafe", "workwear", "warm", "casual"],
      prompt:
        "Dark espresso canvas utility apron tied over a striped cream-and-tan long-sleeve knit sweater, dark straight trousers, comfortable leather shoes.",
    },
    {
      id: "w_cozy_loungewear",
      label: "Oversized Lounge Cardigan",
      category: "Cozy",
      tags: ["indoor", "home", "soft", "relaxed"],
      prompt:
        "Thick heather-taupe draped lounge cardigan over a soft ivory cotton tee, relaxed knit jogger pants, plush ribbed house socks.",
    },
    {
      id: "w_cozy_puffer_winter",
      label: "Winter Parka & Boots",
      category: "Cozy",
      tags: ["snow", "cold", "outerwear", "insulated"],
      prompt:
        "Insulated olive-green winter parka with a faux-fur trimmed hood, chunky charcoal scarf, dark thermal pants, sturdy shearling-lined snow boots.",
    },
    // Formal (4)
    {
      id: "w_formal_tailored_suit",
      label: "Tailored Charcoal Suit",
      category: "Formal",
      tags: ["evening", "sharp", "suit", "classic"],
      prompt:
        "Sharply tailored charcoal wool single-breasted suit jacket and matching trousers, crisp white dress shirt, muted silk tie, polished black oxford shoes.",
    },
    {
      id: "w_formal_evening_gown",
      label: "Midnight Evening Gown",
      category: "Formal",
      tags: ["gala", "elegant", "dress", "luxury"],
      prompt:
        "Floor-length midnight-blue satin evening gown with subtle silver beadwork at the shoulders, draped bodice, delicate heeled dress shoes.",
    },
    {
      id: "w_formal_masquerade",
      label: "Masquerade Velvet Coat",
      category: "Formal",
      tags: ["ball", "ornate", "velvet", "gothic"],
      prompt:
        "Tailored burgundy velvet long evening coat with antique gold braiding over black silk attire, fitted waist sash, sleek black dress boots.",
    },
    {
      id: "w_formal_gala_jacket",
      label: "Ivory Gala Ensemble",
      category: "Formal",
      tags: ["party", "modern", "champagne", "refined"],
      prompt:
        "Structured ivory shawl-lapel dinner jacket over a black silk blouse or shirt, high-waisted tailored black trousers, polished dress shoes.",
    },
    // Sci-Fi (4)
    {
      id: "w_scifi_techwear",
      label: "Urban Techwear Shell",
      category: "Sci-Fi",
      tags: ["cyberpunk", "futuristic", "utility", "street"],
      prompt:
        "Asymmetric matte-black waterproof techwear shell jacket with subtle teal seam piping, tactical harness straps, tapered slate cargo pants, sleek armored sneakers.",
    },
    {
      id: "w_scifi_flight_suit",
      label: "Orbital Flight Suit",
      category: "Sci-Fi",
      tags: ["pilot", "space", "sleek", "jumpsuit"],
      prompt:
        "Fitted off-white and slate-blue paneled flight jumpsuit with reinforced shoulder seams, collar communication ring, utility belt pouches, magnetic deck boots.",
    },
    {
      id: "w_scifi_cyber_trench",
      label: "Neon District Longcoat",
      category: "Sci-Fi",
      tags: ["futuristic", "noir", "coat", "rain"],
      prompt:
        "High-collared dark graphite synthetic longcoat with minimalist luminous trim, structured charcoal turtleneck, slim utility pants, matte combat boots.",
    },
    {
      id: "w_scifi_lab_coat",
      label: "Research Specialist Coat",
      category: "Sci-Fi",
      tags: ["scientist", "clean", "futuristic", "smart"],
      prompt:
        "Crisp tailored pearl-white knee-length lab coat with silver magnetic fasteners over a navy high-neck compression top, slate fitted trousers, clean minimalist boots.",
    },
    // Holiday (8)
    {
      id: "w_holiday_xmas_knit",
      label: "Festive Holiday Sweater",
      category: "Holiday",
      tags: ["christmas", "winter", "cozy", "sweater"],
      prompt:
        "Cozy crimson-and-cream Fair Isle patterned holiday knit sweater, dark green corduroy trousers, warm wool scarf, cuffed suede ankle boots.",
    },
    {
      id: "w_holiday_xmas_velvet",
      label: "Velvet Holiday Coat",
      category: "Holiday",
      tags: ["christmas", "winter", "dressy", "velvet"],
      prompt:
        "Deep evergreen velvet belted winter coat with soft ivory trim at cuffs and collar, dark fitted trousers, black leather ankle boots.",
    },
    {
      id: "w_holiday_halloween_witch",
      label: "Gothic Autumn Witch/Warlock",
      category: "Holiday",
      tags: ["halloween", "spooky", "autumn", "hat"],
      prompt:
        "Pointed wide-brim charcoal felt witch hat, layered black-and-plum draped coat with bronze buckles, dark laced vest, tall buckled leather boots.",
    },
    {
      id: "w_holiday_halloween_masq",
      label: "Midnight Masquerade Cape",
      category: "Holiday",
      tags: ["halloween", "gothic", "formal", "cape"],
      prompt:
        "Tailored black satin suit or bodice paired with a short crimson-lined velvet shoulder cape, ornate silver filigree clasp, dark polished dress boots.",
    },
    {
      id: "w_holiday_nye_gala",
      label: "Midnight Sparkle Gala",
      category: "Holiday",
      tags: ["new years", "party", "gold", "formal"],
      prompt:
        "Tailored black evening jacket with subtle champagne-gold sequin lapels, crisp dark satin shirt, sleek tailored trousers, polished black dress shoes.",
    },
    {
      id: "w_holiday_valentines",
      label: "Romantic Wine Blazer",
      category: "Holiday",
      tags: ["valentines", "date", "romantic", "formal"],
      prompt:
        "Soft wine-red tailored blazer over a silky blush-ivory top, charcoal tailored trousers or pleated skirt, sleek dark leather dress shoes.",
    },
    {
      id: "w_holiday_lunar_new_year",
      label: "Embroidered Red & Gold Formal",
      category: "Holiday",
      tags: ["lunar new year", "festive", "silk", "traditional"],
      prompt:
        "Modern crimson silk mandarin-collar jacket adorned with delicate golden cloud embroidery and knotted frog buttons, black tailored trousers, dark embroidered cloth shoes.",
    },
    {
      id: "w_holiday_summer_yukata",
      label: "Summer Festival Yukata",
      category: "Holiday",
      tags: ["summer", "festival", "yukata", "fireworks"],
      prompt:
        "Breezy indigo cotton festival yukata patterned with white wave motifs, wide crimson woven obi sash tied neatly at the waist, simple wooden sandals.",
    },
  ],

  pose: [
    // Casual (5)
    {
      id: "p_casual_neutral",
      label: "Relaxed Standing",
      category: "Casual",
      tags: ["neutral", "full body", "default", "front"],
      prompt:
        "Standing upright facing the camera in a relaxed full-body neutral stance, arms resting easily slightly away from the sides, both boots clearly visible with clean margins.",
    },
    {
      id: "p_casual_leaning",
      label: "Casual Shoulder Lean",
      category: "Casual",
      tags: ["relaxed", "hip", "standing", "effortless"],
      prompt:
        "Leaning casually with one shoulder relaxed and weight shifted onto one hip, natural easy stance, full figure clearly inside frame.",
    },
    {
      id: "p_casual_walking",
      label: "Walking Forward",
      category: "Casual",
      tags: ["stride", "movement", "candid", "street"],
      prompt:
        "Mid-stride walking forward naturally toward the camera, relaxed swinging arms, confident easy movement.",
    },
    {
      id: "p_casual_pockets",
      label: "Hands in Pockets",
      category: "Casual",
      tags: ["cool", "relaxed", "urban", "standing"],
      prompt:
        "Standing three-quarter turn with hands tucked loosely into jacket or trouser pockets, relaxed shoulders, composed posture.",
    },
    {
      id: "p_casual_stretching",
      label: "Morning Stretch",
      category: "Casual",
      tags: ["relaxed", "arms up", "candid", "wake"],
      prompt:
        "Standing slightly angled stretching both arms gently upward behind the shoulders, chest lifted in a relaxed refreshing stretch.",
    },
    // Portrait (5)
    {
      id: "p_portrait_over_shoulder",
      label: "Over-the-Shoulder Glance",
      category: "Portrait",
      tags: ["poised", "turn", "classic", "dramatic"],
      prompt:
        "Standing turned three-quarters away from the camera, glancing back over one shoulder with a poised confident posture.",
    },
    {
      id: "p_portrait_chin_rest",
      label: "Chin Resting on Hand",
      category: "Portrait",
      tags: ["thoughtful", "seated", "close", "cafe"],
      prompt:
        "Seated comfortably with one elbow braced on a surface and chin resting lightly against curled fingers, head tilted slightly toward the viewer.",
    },
    {
      id: "p_portrait_collar_adjust",
      label: "Adjusting Collar / Cuff",
      category: "Portrait",
      tags: ["refined", "stylish", "candid", "formal"],
      prompt:
        "Three-quarter upright stance with one hand raised lightly to adjust a coat collar or cuff, polished poised attitude.",
    },
    {
      id: "p_portrait_arms_folded",
      label: "Arms Lightly Folded",
      category: "Portrait",
      tags: ["confident", "composed", "leader", "standing"],
      prompt:
        "Standing tall with feet shoulder-width apart and arms lightly folded across the torso, poised grounded stance.",
    },
    {
      id: "p_portrait_wind_tucked",
      label: "Catching the Breeze",
      category: "Portrait",
      tags: ["breeze", "dynamic", "soft", "candid"],
      prompt:
        "Standing turned slightly sideways into a light breeze, one hand gently brushing near the temple, natural flowing posture.",
    },
    // Action (5)
    {
      id: "p_action_sprint",
      label: "Mid-Stride Sprint",
      category: "Action",
      tags: ["run", "fast", "dynamic", "chase"],
      prompt:
        "Dynamic forward sprint angled diagonally across the frame, knees driving high, torso leaning forward, strong kinetic momentum.",
    },
    {
      id: "p_action_combat_ready",
      label: "Combat Ready Stance",
      category: "Action",
      tags: ["guard", "battle", "balanced", "heroic"],
      prompt:
        "Low balanced combat-ready stance, feet braced wide apart, torso twisted slightly in guard, intense focused posture.",
    },
    {
      id: "p_action_crouch_lookout",
      label: "Crouched Lookout",
      category: "Action",
      tags: ["stealth", "scout", "low", "kneel"],
      prompt:
        "Crouched low on one knee in an alert scout posture, one hand resting near the knee for balance, leaning forward attentively.",
    },
    {
      id: "p_action_triumphant",
      label: "Heroic Overlook Stance",
      category: "Action",
      tags: ["proud", "victory", "cliff", "tall"],
      prompt:
        "Standing firmly with one foot stepped slightly forward and chest lifted, chin raised proudly toward the horizon, heroic silhouette.",
    },
    {
      id: "p_action_leap",
      label: "Dynamic Midair Leap",
      category: "Action",
      tags: ["airborne", "jump", "acrobatic", "action"],
      prompt:
        "Midair acrobatic leap suspended clearly above the ground, one knee tucked high and trailing leg extended back, arms balanced wide for motion.",
      meta: { airborne: true },
    },
    // Cozy (4)
    {
      id: "p_cozy_cafe_seated",
      label: "Seated at Table",
      category: "Cozy",
      tags: ["chair", "cafe", "relaxed", "indoors"],
      prompt:
        "Seated comfortably at a small table with shoulders relaxed and forearms resting lightly near the tabletop, facing three-quarters toward the viewer.",
    },
    {
      id: "p_cozy_warming_hands",
      label: "Warming Hands",
      category: "Cozy",
      tags: ["winter", "fire", "cupped", "cold"],
      prompt:
        "Standing slightly hunched against cool air with both palms held close together in front of the chest as if warming hands.",
    },
    {
      id: "p_cozy_window_sit",
      label: "Seated by Window",
      category: "Cozy",
      tags: ["quiet", "knees", "indoor", "soft"],
      prompt:
        "Seated sideways on a cushioned ledge with one knee drawn comfortably up and back angled lightly, looking peacefully toward the viewer.",
    },
    {
      id: "p_cozy_stargazing",
      label: "Gazing Upward",
      category: "Cozy",
      tags: ["sky", "wonder", "night", "calm"],
      prompt:
        "Standing calmly with shoulders relaxed and head tilted upward in quiet wonder toward the sky above, open peaceful posture.",
    },
    // Social (4)
    {
      id: "p_social_wave",
      label: "Friendly Wave",
      category: "Social",
      tags: ["greeting", "hello", "cheerful", "casual"],
      prompt:
        "Standing facing forward with one hand raised in a natural friendly wave, opposite arm relaxed, open welcoming posture.",
    },
    {
      id: "p_social_candid_laugh",
      label: "Candid Turning Step",
      category: "Social",
      tags: ["joy", "candid", "date", "natural"],
      prompt:
        "Caught mid-turn toward the viewer as if turning around in conversation, light shifting step, expressive candid posture.",
    },
    {
      id: "p_social_beckon",
      label: "Inviting Walk Ahead",
      category: "Social",
      tags: ["pov", "guide", "travel", "social"],
      prompt:
        "Stepping slightly ahead while turning back toward the camera with one open hand extended in an inviting follow-me gesture.",
    },
    {
      id: "p_social_dance_twirl",
      label: "Graceful Slow Twirl",
      category: "Social",
      tags: ["party", "formal", "dance", "movement"],
      prompt:
        "Mid-turn in a light graceful dance step, shoulders rotated gently, one foot pivoting and arms balanced effortlessly.",
    },
    // Holiday (3)
    {
      id: "p_holiday_offering_gift",
      label: "Offering a Present",
      category: "Holiday",
      tags: ["christmas", "valentines", "gift", "kind"],
      prompt:
        "Standing warmly angled toward the viewer with both hands extended slightly forward as if offering something cherished.",
    },
    {
      id: "p_holiday_toast",
      label: "Celebratory Toast",
      category: "Holiday",
      tags: ["new years", "party", "cheers", "festive"],
      prompt:
        "Standing tall in a celebratory three-quarter stance with one arm raised slightly forward in a cheerful toast gesture.",
    },
    {
      id: "p_holiday_lantern_hold",
      label: "Holding Lantern High",
      category: "Holiday",
      tags: ["halloween", "lunar new year", "lantern", "night"],
      prompt:
        "Standing balanced and slightly turned with one arm bent upward beside shoulder height as if raising a light to illuminate the path ahead.",
    },
  ],

  props: [
    // Everyday (5)
    {
      id: "pr_everyday_empty",
      label: "Empty Hands",
      category: "Everyday",
      tags: ["none", "clean", "neutral"],
      prompt: "Empty hands, no carried gear.",
    },
    {
      id: "pr_everyday_umbrella",
      label: "Clear Umbrella",
      category: "Everyday",
      tags: ["rain", "city", "modern", "weather"],
      prompt:
        "Holding the curved handle of a transparent rain umbrella resting above shoulder height.",
    },
    {
      id: "pr_everyday_camera",
      label: "Vintage Film Camera",
      category: "Everyday",
      tags: ["travel", "photo", "hobby", "retro"],
      prompt:
        "Classic silver-and-black 35mm rangefinder camera held carefully with both hands on a woven neck strap.",
      meta: { twoHanded: true },
    },
    {
      id: "pr_everyday_tote",
      label: "Canvas Market Tote",
      category: "Everyday",
      tags: ["shopping", "casual", "street", "flowers"],
      prompt:
        "Structured cream canvas tote bag hooked over one forearm with fresh greenery peeking out the top.",
    },
    {
      id: "pr_everyday_satchel",
      label: "Leather Messenger Bag",
      category: "Everyday",
      tags: ["travel", "student", "commute", "bag"],
      prompt:
        "Worn cognac-brown leather messenger satchel worn across the body with brass buckle clasps.",
    },
    // Fantasy (5)
    {
      id: "pr_fantasy_lantern",
      label: "Brass Wayfarer Lantern",
      category: "Fantasy",
      tags: ["light", "adventure", "night", "dungeon"],
      prompt:
        "Antique wrought-brass trail lantern with clear glass panes emitting a gentle warm glow, held by its wire bail handle.",
    },
    {
      id: "pr_fantasy_map",
      label: "Rolled Parchment Map",
      category: "Fantasy",
      tags: ["explorer", "scout", "quest", "paper"],
      prompt:
        "Unfolded aged parchment terrain map held carefully open with both hands, fine inked compass lines visible.",
      meta: { twoHanded: true },
    },
    {
      id: "pr_fantasy_staff",
      label: "Carved Wooden Staff",
      category: "Fantasy",
      tags: ["mage", "travel", "druid", "weapon"],
      prompt:
        "Tall slender ash-wood traveler staff capped with a simple bronze ring and smooth river crystal, held vertically in one hand.",
    },
    {
      id: "pr_fantasy_sword_sheath",
      label: "Sheathed Longsword",
      category: "Fantasy",
      tags: ["knight", "warrior", "blade", "belt"],
      prompt:
        "Dark leather-scabbarded steel longsword worn securely at the hip with one hand resting lightly on the wrapped pommel.",
    },
    {
      id: "pr_fantasy_spyglass",
      label: "Collapsing Brass Spyglass",
      category: "Fantasy",
      tags: ["pirate", "scout", "sailor", "explorer"],
      prompt:
        "Compact polished brass collapsing spyglass held loosely in one hand with leather-wrapped grip.",
    },
    // Cozy (4)
    {
      id: "pr_cozy_mug",
      label: "Steaming Ceramic Mug",
      category: "Cozy",
      tags: ["coffee", "tea", "cocoa", "warm"],
      prompt:
        "Handcrafted speckled ceramic mug filled with hot tea or cocoa, delicate wisps of steam rising, cradled with both hands.",
      meta: { twoHanded: true },
    },
    {
      id: "pr_cozy_book",
      label: "Open Hardcover Book",
      category: "Cozy",
      tags: ["reading", "library", "quiet", "study"],
      prompt:
        "Thick cloth-bound hardcover book held open across both palms with a woven ribbon bookmark trailing down.",
      meta: { twoHanded: true },
    },
    {
      id: "pr_cozy_teacup",
      label: "Porcelain Teacup & Saucer",
      category: "Cozy",
      tags: ["tea", "afternoon", "cafe", "delicate"],
      prompt:
        "Delicate ivory porcelain teacup resting on a small matching saucer held gracefully in one hand.",
    },
    {
      id: "pr_cozy_scarf_bundle",
      label: "Fresh Pastry Paper Bag",
      category: "Cozy",
      tags: ["bakery", "morning", "street", "cafe"],
      prompt:
        "Crisp folded kraft-paper bakery bag held gently against the forearm with a paper coffee cup in the opposite hand.",
      meta: { twoHanded: true },
    },
    // Creative (3)
    {
      id: "pr_creative_guitar",
      label: "Acoustic Guitar",
      category: "Creative",
      tags: ["music", "bard", "campfire", "instrument"],
      prompt:
        "Warm spruce-wood acoustic guitar slung comfortably on a woven strap across the torso, hands poised near the strings.",
      meta: { twoHanded: true },
    },
    {
      id: "pr_creative_sketchbook",
      label: "Sketchbook & Pencil",
      category: "Creative",
      tags: ["art", "drawing", "studio", "hobby"],
      prompt:
        "Spiral-bound cream sketchbook cradled against one forearm while holding a wooden graphite drawing pencil in the opposite hand.",
      meta: { twoHanded: true },
    },
    {
      id: "pr_creative_bouquet",
      label: "Fresh Wildflower Bouquet",
      category: "Creative",
      tags: ["flowers", "spring", "gift", "nature"],
      prompt:
        "Hand-tied bouquet of fresh wildflowers and eucalyptus wrapped in brown kraft paper and twine, cradled casually.",
    },
    // Sci-Fi (3)
    {
      id: "pr_scifi_datapad",
      label: "Translucent Data Slate",
      category: "Sci-Fi",
      tags: ["tablet", "future", "cyber", "work"],
      prompt:
        "Slim edge-lit glass data slate displaying clean abstract geometric readouts, held cleanly in one hand.",
    },
    {
      id: "pr_scifi_helmet",
      label: "Flight Helmet at Hip",
      category: "Sci-Fi",
      tags: ["pilot", "space", "visor", "gear"],
      prompt:
        "Sleek matte-white orbital flight helmet with tinted reflective visor tucked securely under one arm against the hip.",
    },
    {
      id: "pr_scifi_holocompass",
      label: "Holographic Field Beacon",
      category: "Sci-Fi",
      tags: ["tech", "navigation", "scout", "gadget"],
      prompt:
        "Compact anodized metal field beacon emitting a small cyan holographic ring above the palm.",
    },
    // Holiday (6)
    {
      id: "pr_holiday_gift_box",
      label: "Wrapped Holiday Gift",
      category: "Holiday",
      tags: ["christmas", "present", "ribbon", "birthday"],
      prompt:
        "Square holiday gift box wrapped in deep crimson paper and tied with a crisp satin gold ribbon bow, held carefully with both hands.",
      meta: { twoHanded: true },
    },
    {
      id: "pr_holiday_jackolantern",
      label: "Carved Jack-o'-Lantern",
      category: "Holiday",
      tags: ["halloween", "pumpkin", "autumn", "spooky"],
      prompt:
        "Hollowed orange pumpkin jack-o'-lantern with a classic carved grin glowing softly from within, carried by the stem or cradled on one hip.",
    },
    {
      id: "pr_holiday_champagne",
      label: "Sparkling Celebration Flute",
      category: "Holiday",
      tags: ["new years", "party", "toast", "glass"],
      prompt:
        "Tall crystal champagne flute filled with sparkling golden cider or bubbles, held delicately by the slender stem.",
    },
    {
      id: "pr_holiday_roses",
      label: "Red Rose Bouquet",
      category: "Holiday",
      tags: ["valentines", "romantic", "flowers", "gift"],
      prompt:
        "Lush tied bouquet of deep crimson roses wrapped neatly in cream paper and finished with a dark satin ribbon.",
    },
    {
      id: "pr_holiday_paper_lantern",
      label: "Red Festival Paper Lantern",
      category: "Holiday",
      tags: ["lunar new year", "festival", "glow", "tassel"],
      prompt:
        "Traditional round red silk paper lantern decorated with gold trim and a hanging tassel, suspended from a short bamboo carry stick.",
    },
    {
      id: "pr_holiday_sparkler",
      label: "Hand Sparkler",
      category: "Holiday",
      tags: ["new years", "summer", "fireworks", "celebration"],
      prompt:
        "Slender handheld metal sparkler bursting with crisp golden star-shaped sparks held safely away from the face.",
    },
  ],

  setting: [
    // Cozy (6)
    {
      id: "s_cozy_cafe",
      label: "Corner Bookstore Cafe",
      category: "Cozy",
      tags: ["coffee", "indoor", "wood", "modern"],
      prompt:
        "Intimate neighborhood corner cafe with wooden bookshelves, small bistro tables, potted trailing plants, and framed rain-dotted street windows.",
      meta: { worldGenre: "modern", recommendedLighting: "daylight" },
    },
    {
      id: "s_cozy_library",
      label: "Warm Old Library",
      category: "Cozy",
      tags: ["books", "study", "academic", "indoor"],
      prompt:
        "Tall oak-paneled library hall lined floor-to-ceiling with leather-bound volumes, rolling brass ladders, antique study desks, and patterned rugs.",
      meta: { worldGenre: "timeless", recommendedLighting: "torchlight" },
    },
    {
      id: "s_cozy_fireplace_room",
      label: "Fireplace Living Room",
      category: "Cozy",
      tags: ["hearth", "cabin", "home", "winter"],
      prompt:
        "Cozy timber living room with a stone hearth fireplace, plush knit throws draped over an armchair, wooden side table, and braided wool rug.",
      meta: { worldGenre: "modern", recommendedLighting: "torchlight" },
    },
    {
      id: "s_cozy_art_studio",
      label: "Artist Atelier Loft",
      category: "Cozy",
      tags: ["creative", "paint", "windows", "loft"],
      prompt:
        "Airy wooden-floored art studio loft with tall arched skylight windows, stacked stretched canvases, wooden easels, and glass jars of brushes.",
      meta: { worldGenre: "modern", recommendedLighting: "daylight" },
    },
    {
      id: "s_cozy_tavern",
      label: "Rustic Timber Tavern",
      category: "Cozy",
      tags: ["inn", "medieval", "fantasy", "wood"],
      prompt:
        "Welcoming timber-beamed medieval tavern common room with long oak tables, stone archway hearth, hanging pewter mugs, and carved bar counter.",
      meta: { worldGenre: "fantasy", recommendedLighting: "torchlight" },
    },
    {
      id: "s_cozy_greenhouse",
      label: "Botanical Glasshouse",
      category: "Cozy",
      tags: ["plants", "flowers", "glass", "peaceful"],
      prompt:
        "Victorian wrought-iron glass conservatory filled with terracotta pots, lush hanging ferns, blooming orchids, and stone garden walkways.",
      meta: { worldGenre: "timeless", recommendedLighting: "daylight" },
    },
    // Nature (6)
    {
      id: "s_nature_woodland",
      label: "Mossy Woodland Trail",
      category: "Nature",
      tags: ["forest", "trees", "trail", "green"],
      prompt:
        "Peaceful woodland footpath winding between tall mossy oaks, lush undergrowth ferns, scattered wildflowers, and distant misty ridge lines.",
      meta: { worldGenre: "timeless", recommendedLighting: "daylight" },
    },
    {
      id: "s_nature_autumn_park",
      label: "Golden Autumn Lane",
      category: "Nature",
      tags: ["fall", "leaves", "maples", "park"],
      prompt:
        "Tree-lined park walkway carpeted in fallen amber and crimson maple leaves, low wrought-iron benches, and layered autumn canopy.",
      meta: { worldGenre: "timeless", recommendedLighting: "golden_hour" },
    },
    {
      id: "s_nature_coastal_cliffs",
      label: "Breezy Coastal Cliffs",
      category: "Nature",
      tags: ["ocean", "sea", "cliffs", "grass"],
      prompt:
        "Dramatic grassy coastal clifftop overlooking deep rolling ocean waves, weathered wooden fence posts, distant lighthouse, and drifting sea mist.",
      meta: { worldGenre: "timeless", recommendedLighting: "golden_hour" },
    },
    {
      id: "s_nature_cherry_blossom",
      label: "Cherry Blossom Avenue",
      category: "Nature",
      tags: ["spring", "sakura", "petals", "pink"],
      prompt:
        "Quiet stone-paved riverside avenue framed by arching blooming cherry blossom trees, delicate petals drifting across the pathway and calm water.",
      meta: { worldGenre: "timeless", recommendedLighting: "daylight" },
    },
    {
      id: "s_nature_mountain_overlook",
      label: "Alpine Ridge Overlook",
      category: "Nature",
      tags: ["peaks", "hiking", "epic", "vista"],
      prompt:
        "High rocky alpine trail overlook surrounded by wild heather and granite boulders, panoramic jagged mountain peaks stretching across the horizon.",
      meta: { worldGenre: "timeless", recommendedLighting: "golden_hour" },
    },
    {
      id: "s_nature_snowy_pines",
      label: "Quiet Snowy Pine Trail",
      category: "Nature",
      tags: ["winter", "snow", "evergreen", "bridge"],
      prompt:
        "Hushed snow-blanketed pine forest trail crossing a small frosted wooden footbridge over a clear winter stream.",
      meta: { worldGenre: "timeless", recommendedLighting: "match_setting" },
    },
    // Urban (5)
    {
      id: "s_urban_cobblestone",
      label: "European Cobblestone Street",
      category: "Urban",
      tags: ["old town", "europe", "cafe", "historic"],
      prompt:
        "Charming narrow cobblestone lane lined with pastel plaster townhouses, flower-boxed balconies, wrought-iron street lamps, and outdoor bistro awnings.",
      meta: { worldGenre: "modern", recommendedLighting: "golden_hour" },
    },
    {
      id: "s_urban_rainy_neon",
      label: "Rain-Slicked Neon Alley",
      category: "Urban",
      tags: ["night", "cyberpunk", "city", "reflections"],
      prompt:
        "Dense downtown city alleyway after rain with glossy puddle reflections, overhead signage frames, stacked balconies, and steam vents.",
      meta: { worldGenre: "modern", recommendedLighting: "neon_night" },
    },
    {
      id: "s_urban_night_market",
      label: "Bustling Lantern Market",
      category: "Urban",
      tags: ["street food", "festival", "stalls", "crowd"],
      prompt:
        "Lively open-air market street packed with wooden food stalls, draped cloth banners, hanging paper lanterns, and soft out-of-focus background silhouettes.",
      meta: { worldGenre: "timeless", recommendedLighting: "match_setting" },
    },
    {
      id: "s_urban_train_platform",
      label: "Quiet Train Platform",
      category: "Urban",
      tags: ["commute", "station", "travel", "anime"],
      prompt:
        "Clean suburban elevated railway platform with yellow safety tiles, glass shelter awning, overhead power lines, and distant city skyline.",
      meta: { worldGenre: "modern", recommendedLighting: "golden_hour" },
    },
    {
      id: "s_urban_rooftop",
      label: "City Rooftop Terrace",
      category: "Urban",
      tags: ["skyline", "balcony", "modern", "dusk"],
      prompt:
        "Spacious high-rise rooftop terrace bordered by glass railings and minimalist planter boxes, sweeping layered metropolitan skyline in the distance.",
      meta: { worldGenre: "modern", recommendedLighting: "golden_hour" },
    },
    // Fantasy (4)
    {
      id: "s_fantasy_ruins",
      label: "Ancient Mossy Ruins",
      category: "Fantasy",
      tags: ["temple", "stone", "overgrown", "adventure"],
      prompt:
        "Weathered sandstone temple ruins half-reclaimed by creeping vines, broken fluted columns, carved archway stones, and wild meadow grasses.",
      meta: { worldGenre: "fantasy", recommendedLighting: "golden_hour" },
    },
    {
      id: "s_fantasy_harbor",
      label: "Wooden Harbor Boardwalk",
      category: "Fantasy",
      tags: ["ships", "port", "docks", "coastal"],
      prompt:
        "Weathered timber harbor boardwalk lined with coiled mooring ropes, wooden barrels, moored tall-masted sailing vessels, and sloped town rooftops.",
      meta: { worldGenre: "fantasy", recommendedLighting: "daylight" },
    },
    {
      id: "s_fantasy_courtyard",
      label: "Castle Stone Courtyard",
      category: "Fantasy",
      tags: ["fortress", "arches", "royal", "medieval"],
      prompt:
        "Expansive limestone castle courtyard framed by pointed stone colonnades, carved banners, central dry fountain basin, and towering battlements.",
      meta: { worldGenre: "fantasy", recommendedLighting: "daylight" },
    },
    {
      id: "s_fantasy_cliff_bridge",
      label: "High Canyon Stone Bridge",
      category: "Fantasy",
      tags: ["epic", "waterfall", "vista", "bridge"],
      prompt:
        "Ancient arched stone bridge spanning a misty mountain ravine with distant cascading waterfalls, terraced cliffs, and wind-bent cypress trees.",
      meta: { worldGenre: "fantasy", recommendedLighting: "golden_hour" },
    },
    // Sci-Fi (3)
    {
      id: "s_scifi_observatory",
      label: "Orbital Observatory Deck",
      category: "Sci-Fi",
      tags: ["space", "stars", "station", "glass"],
      prompt:
        "Curved minimalist spacecraft observation deck with soaring reinforced panoramic glass panels overlooking distant ringed planets and dense starfields.",
      meta: { worldGenre: "scifi", recommendedLighting: "neon_night" },
    },
    {
      id: "s_scifi_cyber_atrium",
      label: "Futuristic Transit Atrium",
      category: "Sci-Fi",
      tags: ["modern", "architecture", "clean", "glass"],
      prompt:
        "Monumental sleek glass-and-titanium transit concourse with sweeping suspended walkways, vertical indoor gardens, and soft abstract wayfinding panels.",
      meta: { worldGenre: "scifi", recommendedLighting: "daylight" },
    },
    {
      id: "s_scifi_hangar",
      label: "Starship Maintenance Bay",
      category: "Sci-Fi",
      tags: ["mech", "industrial", "pilot", "hangar"],
      prompt:
        "Cavernous industrial landing hangar with painted floor markings, overhead gantry cranes, stacked equipment crates, and sleek docked craft silhouettes.",
      meta: { worldGenre: "scifi", recommendedLighting: "match_setting" },
    },
    // Holiday (8)
    {
      id: "s_holiday_xmas_room",
      label: "Decorated Holiday Hearth",
      category: "Holiday",
      tags: ["christmas", "tree", "fireplace", "cozy"],
      prompt:
        "Warm wood-paneled living room beside a tall evergreen pine tree decorated with glass ornaments, wrapped gifts beneath, garlands on the stone mantel, and frosted windowpanes.",
      meta: { worldGenre: "modern", recommendedLighting: "holiday_fairy" },
    },
    {
      id: "s_holiday_xmas_village",
      label: "Snowy Holiday Market Square",
      category: "Holiday",
      tags: ["christmas", "snow", "winter", "village"],
      prompt:
        "Snow-dusted cobblestone village square framed by timber chalet stalls, evergreen garlands draped overhead, twinkling festoon strands, and a tall decorated town tree.",
      meta: { worldGenre: "timeless", recommendedLighting: "holiday_fairy" },
    },
    {
      id: "s_holiday_halloween_porch",
      label: "Pumpkin-Lit Autumn Porch",
      category: "Holiday",
      tags: ["halloween", "pumpkins", "autumn", "porch"],
      prompt:
        "Historic wooden front porch wrapped in autumn leaves and dry cornstalks, rows of carved pumpkins lining the steps, wrought-iron railings, and drifting evening mist.",
      meta: { worldGenre: "modern", recommendedLighting: "holiday_halloween" },
    },
    {
      id: "s_holiday_nye_rooftop",
      label: "New Year's Fireworks Terrace",
      category: "Holiday",
      tags: ["new years", "fireworks", "skyline", "party"],
      prompt:
        "Festive high-rise rooftop balcony draped with subtle metallic bunting above a sprawling city skyline, colorful bursts of celebratory fireworks blooming across the night sky.",
      meta: { worldGenre: "modern", recommendedLighting: "holiday_fireworks" },
    },
    {
      id: "s_holiday_valentines_garden",
      label: "Candlelit Rose Garden Arch",
      category: "Holiday",
      tags: ["valentines", "romantic", "roses", "evening"],
      prompt:
        "Secluded stone courtyard garden beneath a climbing trellis arch heavy with crimson and blush roses, small bistro table, and soft bokeh candles along the low wall.",
      meta: { worldGenre: "timeless", recommendedLighting: "torchlight" },
    },
    {
      id: "s_holiday_lunar_street",
      label: "Lantern-Strung Festival Street",
      category: "Holiday",
      tags: ["lunar new year", "red lanterns", "courtyard", "festive"],
      prompt:
        "Historic courtyard thoroughfare canopied with rows of glowing round red silk lanterns, gilded wooden eaves, red paper couplets beside timber doors, and festive confetti.",
      meta: { worldGenre: "timeless", recommendedLighting: "holiday_lanterns" },
    },
    {
      id: "s_holiday_summer_boardwalk",
      label: "Summer Festival Boardwalk",
      category: "Holiday",
      tags: ["summer", "beach", "lanterns", "fireworks"],
      prompt:
        "Lively wooden seaside festival boardwalk strung with warm festoon paper lanterns overlooking calm dark water, distant Ferris wheel lights, and blooming summer fireworks.",
      meta: { worldGenre: "modern", recommendedLighting: "holiday_fireworks" },
    },
    {
      id: "s_holiday_harvest_orchard",
      label: "Autumn Harvest Orchard Porch",
      category: "Holiday",
      tags: ["thanksgiving", "autumn", "harvest", "orchard"],
      prompt:
        "Rustic timber farmhouse porch overlooking golden apple orchard rows, stacked wooden crates of gourds and autumn foliage, woven wreath on the paneled door.",
      meta: { worldGenre: "timeless", recommendedLighting: "golden_hour" },
    },
  ],

  lighting: [
    // Daytime (4)
    {
      id: "l_day_soft",
      label: "Soft Daylight",
      category: "Daytime",
      tags: ["natural", "clean", "even", "bright"],
      prompt:
        "Soft natural daylight, even flattering illumination across face and clothing, airy clean shadows.",
    },
    {
      id: "l_day_morning",
      label: "Crisp Morning Sun",
      category: "Daytime",
      tags: ["fresh", "dawn", "cool", "bright"],
      prompt:
        "Crisp clear morning sunlight coming gently from the side, cool fresh shadows and bright delicate highlights.",
    },
    {
      id: "l_day_dappled",
      label: "Dappled Canopy Shade",
      category: "Daytime",
      tags: ["forest", "leaves", "soft", "natural"],
      prompt:
        "Dappled sunlight filtering softly through overhead leaves, gentle organic light patterns and rich balanced midtones.",
    },
    {
      id: "l_day_overcast",
      label: "Overcast Diffused",
      category: "Daytime",
      tags: ["cloudy", "softbox", "muted", "calm"],
      prompt:
        "Diffused overcast sky lighting with zero harsh shadows, crisp true-to-life colors, calm atmospheric tone.",
    },
    // Golden & Sky (3)
    {
      id: "l_sky_golden_hour",
      label: "Golden Hour",
      category: "Golden & Sky",
      tags: ["sunset", "warm", "rim light", "honey"],
      prompt:
        "Warm golden hour sunlight with gentle amber rim lighting along shoulders and elongated soft shadows.",
    },
    {
      id: "l_sky_dusk",
      label: "Pink & Violet Dusk",
      category: "Golden & Sky",
      tags: ["sunset", "pastel", "romantic", "evening"],
      prompt:
        "Soft rose-pink and lavender dusk sky glow, delicate warm horizon fill and cool violet ambient shadows.",
    },
    {
      id: "l_sky_blue_hour",
      label: "Blue Hour Twilight",
      category: "Golden & Sky",
      tags: ["twilight", "deep blue", "moody", "evening"],
      prompt:
        "Deep serene blue-hour twilight ambient light with subtle crisp edge highlights and cool atmospheric depth.",
    },
    // Night & Warm (4)
    {
      id: "l_night_torchlight",
      label: "Torch & Candlelight",
      category: "Night & Warm",
      tags: ["fire", "tavern", "warm", "dramatic"],
      prompt:
        "Warm flickering torchlight and candlelight, rich dramatic shadows and intimate golden-amber glow.",
    },
    {
      id: "l_night_fireplace",
      label: "Cozy Fireplace Glow",
      category: "Night & Warm",
      tags: ["hearth", "cozy", "indoor", "amber"],
      prompt:
        "Low warm amber hearth firelight spilling upward across clothing and surroundings, soft cool evening shadows in the background.",
    },
    {
      id: "l_night_moonlight",
      label: "Silver Moonlight",
      category: "Night & Warm",
      tags: ["night", "moon", "cool", "mysterious"],
      prompt:
        "Crisp silver-blue moonlight from high above, clean rim light on silhouette, deep indigo night shadows.",
    },
    {
      id: "l_night_lantern",
      label: "Lantern-Lit Night",
      category: "Night & Warm",
      tags: ["night", "warm", "contrast", "street"],
      prompt:
        "Warm golden practical lantern glow illuminating the foreground against cool deep twilight-blue surroundings.",
    },
    // Stylized (3)
    {
      id: "l_style_neon",
      label: "Neon Rain Contrast",
      category: "Stylized",
      tags: ["cyberpunk", "magenta", "cyan", "night"],
      prompt:
        "Atmospheric night lighting with cool deep shadows and vivid cyan-and-magenta neon reflections from nearby signage.",
    },
    {
      id: "l_style_rim",
      label: "Crisp Studio Rim Light",
      category: "Stylized",
      tags: ["editorial", "clean", "portrait", "contrast"],
      prompt:
        "Clean soft key light paired with a crisp bright rim backlight separating the figure sharply from the background.",
    },
    {
      id: "l_style_chiaroscuro",
      label: "Dramatic Chiaroscuro",
      category: "Stylized",
      tags: ["cinema", "high contrast", "moody", "spotlight"],
      prompt:
        "High-contrast directional beam of warm light emerging from deep velvet shadow, rich painterly tonal drama.",
    },
    // Holiday (4)
    {
      id: "l_holiday_fairy",
      label: "Warm Fairy Lights",
      category: "Holiday",
      tags: ["christmas", "winter", "bokeh", "cozy"],
      prompt:
        "Soft golden-white twinkling fairy lights creating warm circular bokeh in the background with gentle cozy face illumination.",
    },
    {
      id: "l_holiday_halloween",
      label: "Spooky Amber & Moonlight",
      category: "Holiday",
      tags: ["halloween", "orange", "purple", "fog"],
      prompt:
        "Moody Halloween night lighting combining cool silver-violet moonlight above with warm glowing orange jack-o'-lantern uplight.",
    },
    {
      id: "l_holiday_fireworks",
      label: "Celebratory Fireworks Glow",
      category: "Holiday",
      tags: ["new years", "summer", "festival", "sparks"],
      prompt:
        "Vibrant night celebration lighting lit by shifting bursts of gold, rose, and teal fireworks across the sky behind the subject.",
    },
    {
      id: "l_holiday_lanterns",
      label: "Festive Red Lantern Glow",
      category: "Holiday",
      tags: ["lunar new year", "red", "gold", "warm"],
      prompt:
        "Rich celebratory crimson and warm amber glow cast from clusters of glowing overhead paper lanterns against a velvet night sky.",
    },
  ],

  expression: [
    // Warm (4)
    {
      id: "e_warm_calm",
      label: "Calm Confident Smile",
      category: "Warm",
      tags: ["friendly", "default", "poised"],
      prompt: "calm confident smile",
    },
    {
      id: "e_warm_gentle",
      label: "Soft Gentle Smile",
      category: "Warm",
      tags: ["kind", "peaceful", "sweet"],
      prompt: "soft gentle closed-lip smile with relaxed warm eyes",
    },
    {
      id: "e_warm_laugh",
      label: "Warm Genuine Laugh",
      category: "Warm",
      tags: ["happy", "joy", "candid"],
      prompt: "warm genuine laugh with crinkling happy eyes",
    },
    {
      id: "e_warm_serene",
      label: "Serene Peaceful Gaze",
      category: "Warm",
      tags: ["calm", "tranquil", "quiet"],
      prompt: "serene peaceful expression with soft tranquil gaze",
    },
    // Playful (3)
    {
      id: "e_play_smirk",
      label: "Playful Smirk",
      category: "Playful",
      tags: ["mischievous", "teasing", "confident"],
      prompt: "playful mischievous smirk with one slightly raised eyebrow",
    },
    {
      id: "e_play_wink",
      label: "Cheerful Wink",
      category: "Playful",
      tags: ["fun", "greeting", "lively"],
      prompt: "bright cheerful wink paired with a lively grin",
    },
    {
      id: "e_play_curious",
      label: "Curious Head-Tilt",
      category: "Playful",
      tags: ["interested", "inquisitive", "light"],
      prompt: "curious intrigued expression with bright attentive eyes",
    },
    // Focused (3)
    {
      id: "e_focus_determined",
      label: "Focused Determination",
      category: "Focused",
      tags: ["action", "serious", "battle"],
      prompt: "focused determined gaze with set brows and composed resolve",
    },
    {
      id: "e_focus_alert",
      label: "Sharp Alert Gaze",
      category: "Focused",
      tags: ["scout", "watchful", "intense"],
      prompt: "sharp watchful gaze scanning ahead attentively",
    },
    {
      id: "e_focus_stoic",
      label: "Cool Stoic Composure",
      category: "Focused",
      tags: ["calm", "aloof", "refined"],
      prompt: "composed stoic expression with steady unflappable gaze",
    },
    // Emotional (2)
    {
      id: "e_emo_thoughtful",
      label: "Soft Thoughtful Mood",
      category: "Emotional",
      tags: ["reflective", "quiet", "wistful"],
      prompt: "soft thoughtful expression, slightly wistful reflective eyes",
    },
    {
      id: "e_emo_shy",
      label: "Subtle Shy Blush",
      category: "Emotional",
      tags: ["romantic", "bashful", "warm"],
      prompt: "gentle shy smile with subtle warm blush across cheeks",
    },
    // Festive (2)
    {
      id: "e_fest_delight",
      label: "Surprised Delight",
      category: "Festive",
      tags: ["holiday", "gift", "wonder", "happy"],
      prompt: "bright surprised delight with sparkling eyes and open happy smile",
    },
    {
      id: "e_fest_celebratory",
      label: "Radiant Celebration",
      category: "Festive",
      tags: ["party", "toast", "excited", "new years"],
      prompt: "radiant joyful grin full of festive excitement",
    },
  ],
};

export const HOLIDAY_SCENE_PACKS = [
  {
    id: "christmas",
    label: "Christmas / Winter Holidays",
    season: "Winter",
    tagline: "Cozy evergreen hearth or snowy market square with warm fairy lights.",
    worldGenre: "modern",
    outfits: [
      {
        id: "cozy_knit",
        label: "Cozy Festive Knit",
        prompt:
          "Cozy crimson-and-cream Fair Isle patterned holiday knit sweater, dark green corduroy trousers, warm wool scarf, cuffed suede ankle boots.",
      },
      {
        id: "velvet_coat",
        label: "Velvet Holiday Coat",
        prompt:
          "Deep evergreen velvet belted winter coat with soft ivory trim at cuffs and collar, dark fitted trousers, black leather ankle boots.",
      },
      {
        id: "party_attire",
        label: "Holiday Party Ensemble",
        prompt:
          "Tailored forest-green wool blazer over a cream silk knit top, dark charcoal trousers, polished ankle boots.",
      },
    ],
    setting:
      "Warm wood-paneled living room beside a tall evergreen pine tree decorated with glass ornaments, wrapped gifts beneath, garlands on the stone mantel, and frosted windowpanes.",
    props:
      "Square holiday gift box wrapped in deep crimson paper and tied with a crisp satin gold ribbon bow, held carefully with both hands.",
    lighting:
      "Soft golden-white twinkling fairy lights creating warm circular bokeh in the background with gentle cozy face illumination.",
    pose:
      "Standing warmly angled toward the viewer with both hands extended slightly forward as if offering something cherished.",
    expression: "bright surprised delight with sparkling eyes and open happy smile",
  },
  {
    id: "halloween",
    label: "Halloween",
    season: "Autumn",
    tagline: "Pumpkin-lit porch, spooky moonlight, and playful gothic autumn attire.",
    worldGenre: "modern",
    outfits: [
      {
        id: "gothic_witch",
        label: "Gothic Autumn Witch/Warlock",
        prompt:
          "Pointed wide-brim charcoal felt witch hat, layered black-and-plum draped coat with bronze buckles, dark laced vest, tall buckled leather boots.",
      },
      {
        id: "masquerade_cape",
        label: "Midnight Masquerade Cape",
        prompt:
          "Tailored black satin suit or bodice paired with a short crimson-lined velvet shoulder cape, ornate silver filigree clasp, dark polished dress boots.",
      },
      {
        id: "cozy_autumn",
        label: "Cozy Autumn Costume",
        prompt:
          "Burnt-orange chunky knit sweater under a dark charcoal sleeveless vest, black jeans, laced leather boots, subtle bat-shaped brass lapel pin.",
      },
    ],
    setting:
      "Historic wooden front porch wrapped in autumn leaves and dry cornstalks, rows of carved pumpkins lining the steps, wrought-iron railings, and drifting evening mist.",
    props:
      "Hollowed orange pumpkin jack-o'-lantern with a classic carved grin glowing softly from within, carried by the stem or cradled on one hip.",
    lighting:
      "Moody Halloween night lighting combining cool silver-violet moonlight above with warm glowing orange jack-o'-lantern uplight.",
    pose:
      "Standing balanced and slightly turned with one arm bent upward beside shoulder height as if raising a light to illuminate the path ahead.",
    expression: "playful mischievous smirk with one slightly raised eyebrow",
  },
  {
    id: "new_years",
    label: "New Year's Eve",
    season: "Winter",
    tagline: "Rooftop fireworks celebration with formal gala jackets and sparkle.",
    worldGenre: "modern",
    outfits: [
      {
        id: "midnight_gala",
        label: "Midnight Gala Jacket",
        prompt:
          "Tailored black evening jacket with subtle champagne-gold sequin lapels, crisp dark satin shirt, sleek tailored trousers, polished black dress shoes.",
      },
      {
        id: "evening_gown",
        label: "Sparkling Evening Gown",
        prompt:
          "Floor-length midnight-blue satin evening gown with subtle silver beadwork at the shoulders, draped bodice, delicate heeled dress shoes.",
      },
      {
        id: "rooftop_coat",
        label: "Rooftop Wool Coat",
        prompt:
          "Sleek black double-breasted wool overcoat worn over champagne-gold evening attire and a charcoal cashmere scarf, dark leather dress boots.",
      },
    ],
    setting:
      "Festive high-rise rooftop balcony draped with subtle metallic bunting above a sprawling city skyline, colorful bursts of celebratory fireworks blooming across the night sky.",
    props:
      "Tall crystal champagne flute filled with sparkling golden cider or bubbles, held delicately by the slender stem.",
    lighting:
      "Vibrant night celebration lighting lit by shifting bursts of gold, rose, and teal fireworks across the sky behind the subject.",
    pose:
      "Standing tall in a celebratory three-quarter stance with one arm raised slightly forward in a cheerful toast gesture.",
    expression: "radiant joyful grin full of festive excitement",
  },
  {
    id: "valentines",
    label: "Valentine's Day",
    season: "Winter",
    tagline: "Candlelit rose garden arch with wine-red tailoring and soft glow.",
    worldGenre: "timeless",
    outfits: [
      {
        id: "wine_blazer",
        label: "Tailored Wine Blazer",
        prompt:
          "Soft wine-red tailored blazer over a silky blush-ivory top, charcoal tailored trousers or pleated skirt, sleek dark leather dress shoes.",
      },
      {
        id: "romantic_cardigan",
        label: "Romantic Rose Cardigan",
        prompt:
          "Soft dusty-rose draped knit cardigan over a delicate ivory blouse, tailored high-waisted taupe skirt or trousers, classic leather flats or boots.",
      },
      {
        id: "candlelit_date",
        label: "Velvet Date-Night Attire",
        prompt:
          "Deep burgundy velvet fitted jacket or wrap dress with subtle gold button accents, dark sheer tights or tailored trousers, polished evening shoes.",
      },
    ],
    setting:
      "Secluded stone courtyard garden beneath a climbing trellis arch heavy with crimson and blush roses, small bistro table, and soft bokeh candles along the low wall.",
    props:
      "Lush tied bouquet of deep crimson roses wrapped neatly in cream paper and finished with a dark satin ribbon.",
    lighting:
      "Warm flickering candlelight blended with soft twilight ambient fill, gentle golden rim glow and intimate shadows.",
    pose:
      "Standing turned three-quarters away from the camera, glancing back over one shoulder with a poised confident posture.",
    expression: "gentle shy smile with subtle warm blush across cheeks",
  },
  {
    id: "spring_easter",
    label: "Spring / Cherry Blossom & Easter",
    season: "Spring",
    tagline: "Pastel spring layers under blooming sakura trees in crisp daylight.",
    worldGenre: "timeless",
    outfits: [
      {
        id: "pastel_cardigan",
        label: "Pastel Spring Cardigan",
        prompt:
          "Soft buttercup-yellow knit cardigan over a crisp white linen shirt, light dove-gray pleated skirt or chinos, clean tan leather loafers.",
      },
      {
        id: "floral_sundress",
        label: "Botanical Spring Sundress",
        prompt:
          "Airy lavender-and-ivory floral midi sundress with puffed short sleeves, thin braided tan belt, delicate strappy leather sandals.",
      },
      {
        id: "linen_trench",
        label: "Light Linen Trench",
        prompt:
          "Lightweight sage-green linen spring trench coat worn open over a pastel cream sweater and light blue cropped trousers, white sneakers.",
      },
    ],
    setting:
      "Quiet stone-paved riverside avenue framed by arching blooming cherry blossom trees, delicate petals drifting across the pathway and calm water.",
    props:
      "Hand-tied bouquet of fresh wildflowers and eucalyptus wrapped in brown kraft paper and twine, cradled casually.",
    lighting:
      "Soft natural daylight, even flattering illumination across face and clothing, airy clean shadows.",
    pose:
      "Mid-stride walking forward naturally toward the camera, relaxed swinging arms, confident easy movement.",
    expression: "soft gentle closed-lip smile with relaxed warm eyes",
  },
  {
    id: "summer_festival",
    label: "Summer / Fireworks & Beach Festival",
    season: "Summer",
    tagline: "Breezy festival boardwalk, paper lanterns, and sparkling night sky.",
    worldGenre: "modern",
    outfits: [
      {
        id: "festival_yukata",
        label: "Festival Yukata",
        prompt:
          "Breezy indigo cotton festival yukata patterned with white wave motifs, wide crimson woven obi sash tied neatly at the waist, simple wooden sandals.",
      },
      {
        id: "linen_resort",
        label: "Breezy Linen Resort",
        prompt:
          "Relaxed unbuttoned white linen camp-collar shirt over a coral tank or tee, light sand-colored rolled chinos, woven canvas slip-on shoes.",
      },
      {
        id: "boardwalk_casual",
        label: "Sunset Boardwalk Casual",
        prompt:
          "Sleeveless navy-and-white striped summer top, light-wash denim shorts or cropped trousers, braided brown leather belt, white low-top sneakers.",
      },
    ],
    setting:
      "Lively wooden seaside festival boardwalk strung with warm festoon paper lanterns overlooking calm dark water, distant Ferris wheel lights, and blooming summer fireworks.",
    props:
      "Slender handheld metal sparkler bursting with crisp golden star-shaped sparks held safely away from the face.",
    lighting:
      "Vibrant night celebration lighting lit by shifting bursts of gold, rose, and teal fireworks across the sky behind the subject.",
    pose:
      "Caught mid-turn toward the viewer as if turning around in conversation, light shifting step, expressive candid posture.",
    expression: "warm genuine laugh with crinkling happy eyes",
  },
  {
    id: "autumn_harvest",
    label: "Autumn Harvest / Thanksgiving",
    season: "Autumn",
    tagline: "Golden apple orchard porch, cozy layered flannels, and crisp sun.",
    worldGenre: "timeless",
    outfits: [
      {
        id: "layered_flannel",
        label: "Layered Flannel & Scarf",
        prompt:
          "Warm rust-and-cream plaid flannel overshirt layered over a charcoal knit top, chunky knit scarf, dark corduroy pants, suede lace-up boots.",
      },
      {
        id: "wool_coat",
        label: "Camel Wool Coat & Boots",
        prompt:
          "Tailored camel-brown wool coat over an oatmeal turtleneck sweater, dark indigo jeans, polished chestnut knee-high boots.",
      },
      {
        id: "cozy_knit",
        label: "Harvest Knit Sweater",
        prompt:
          "Oversized mustard-ochre ribbed turtleneck sweater, warm espresso pleated trousers or skirt, braided leather belt, brown ankle boots.",
      },
    ],
    setting:
      "Rustic timber farmhouse porch overlooking golden apple orchard rows, stacked wooden crates of gourds and autumn foliage, woven wreath on the paneled door.",
    props:
      "Handcrafted speckled ceramic mug filled with hot tea or cocoa, delicate wisps of steam rising, cradled with both hands.",
    lighting:
      "Warm golden hour sunlight with gentle amber rim lighting along shoulders and elongated soft shadows.",
    pose:
      "Leaning casually with one shoulder relaxed and weight shifted onto one hip, natural easy stance, full figure clearly inside frame.",
    expression: "calm confident smile",
  },
  {
    id: "lunar_new_year",
    label: "Lunar New Year",
    season: "Winter",
    tagline: "Red-and-gold silk tailoring beneath a glowing canopy of lanterns.",
    worldGenre: "timeless",
    outfits: [
      {
        id: "embroidered_formal",
        label: "Embroidered Red & Gold Formal",
        prompt:
          "Modern crimson silk mandarin-collar jacket adorned with delicate golden cloud embroidery and knotted frog buttons, black tailored trousers, dark embroidered cloth shoes.",
      },
      {
        id: "modern_mandarin",
        label: "Modern Mandarin Jacket",
        prompt:
          "Tailored deep-vermilion short structured jacket with subtle gold trim over a cream stand-collar shirt, pleated charcoal trousers, dark leather shoes.",
      },
      {
        id: "crimson_silk_coat",
        label: "Crimson Silk Overcoat",
        prompt:
          "Flowing deep-red brocade long coat featuring understated gold wave motifs layered over ivory inner robes or tailored trousers, dark dress boots.",
      },
    ],
    setting:
      "Historic courtyard thoroughfare canopied with rows of glowing round red silk lanterns, gilded wooden eaves, red paper couplets beside timber doors, and festive confetti.",
    props:
      "Traditional round red silk paper lantern decorated with gold trim and a hanging tassel, suspended from a short bamboo carry stick.",
    lighting:
      "Rich celebratory crimson and warm amber glow cast from clusters of glowing overhead paper lanterns against a velvet night sky.",
    pose:
      "Standing balanced and slightly turned with one arm bent upward beside shoulder height as if raising a light to illuminate the path ahead.",
    expression: "bright cheerful wink paired with a lively grin",
  },
  {
    id: "st_patricks",
    label: "St. Patrick's / Spring Celtic Festival",
    season: "Spring",
    tagline: "Emerald knits and tailored coats in a lively village street or cozy pub.",
    worldGenre: "timeless",
    outfits: [
      {
        id: "emerald_knit",
        label: "Emerald Knit & Coat",
        prompt:
          "Chunky emerald-green cable-knit fisherman sweater under a charcoal tweed wool jacket, dark brown corduroy trousers, sturdy leather brogue boots.",
      },
      {
        id: "festive_tailored",
        label: "Festive Tailored Jacket",
        prompt:
          "Tailored mossy-green tweed blazer with antique brass buttons over a crisp cream shirt, dark woven waistcoat, slate wool trousers, brown oxford boots.",
      },
      {
        id: "cozy_pub_casual",
        label: "Cozy Pub Casual",
        prompt:
          "Deep pine-green flannel shirt with rolled cuffs layered over an ivory thermal tee, dark worn jeans, warm tan knit scarf, rugged leather boots.",
      },
    ],
    setting:
      "Charming narrow cobblestone lane lined with pastel plaster townhouses, flower-boxed balconies, wrought-iron street lamps, and festive emerald pub banners.",
    props:
      "Antique wrought-brass trail lantern with clear glass panes emitting a gentle warm glow, held by its wire bail handle.",
    lighting:
      "Warm golden practical lantern glow illuminating the foreground against cool deep twilight-blue surroundings.",
    pose:
      "Standing facing forward with one hand raised in a natural friendly wave, opposite arm relaxed, open welcoming posture.",
    expression: "warm genuine laugh with crinkling happy eyes",
  },
  {
    id: "winter_solstice",
    label: "Winter Solstice / Snow Day",
    season: "Winter",
    tagline: "Non-denominational quiet snowy forest bridge in crisp twilight.",
    worldGenre: "timeless",
    outfits: [
      {
        id: "shearling_parka",
        label: "Shearling Parka & Scarf",
        prompt:
          "Insulated olive-green winter parka with a faux-fur trimmed hood, chunky charcoal scarf, dark thermal pants, sturdy shearling-lined snow boots.",
      },
      {
        id: "winter_wool_coat",
        label: "Heavy Wool Coat & Mittens",
        prompt:
          "Long slate-blue double-breasted heavy wool coat, thick knit cream scarf and ribbed wool mittens, dark winter trousers, waterproof leather snow boots.",
      },
      {
        id: "fireside_knit",
        label: "Frosty Fireside Knit",
        prompt:
          "Thick Nordic navy-and-silver patterned wool turtleneck sweater, dark charcoal fleece-lined leggings or trousers, tall cuffed winter boots.",
      },
    ],
    setting:
      "Hushed snow-blanketed pine forest trail crossing a small frosted wooden footbridge over a clear winter stream.",
    props:
      "Handcrafted speckled ceramic mug filled with hot tea or cocoa, delicate wisps of steam rising, cradled with both hands.",
    lighting:
      "Deep serene blue-hour twilight ambient light with subtle crisp edge highlights and cool atmospheric depth.",
    pose:
      "Standing calmly with shoulders relaxed and head tilted upward in quiet wonder toward the sky above, open peaceful posture.",
    expression: "serene peaceful expression with soft tranquil gaze",
  },
];

export function listSceneCategories(slot) {
  const items = SCENE_LIBRARY[slot];
  if (!Array.isArray(items)) return [];
  const metaCats = SCENE_SLOTS[slot]?.categories || [];
  const seen = new Set();
  const out = [];
  for (const c of metaCats) {
    if (items.some((item) => item.category === c) && !seen.has(c)) {
      seen.add(c);
      out.push(c);
    }
  }
  for (const item of items) {
    if (item.category && !seen.has(item.category)) {
      seen.add(item.category);
      out.push(item.category);
    }
  }
  return out;
}

export function filterSceneItems(slot, { category = "All", query = "" } = {}) {
  const items = SCENE_LIBRARY[slot];
  if (!Array.isArray(items)) return [];
  const cat = String(category || "All").trim();
  const q = String(query || "").trim().toLowerCase();
  return items.filter((item) => {
    if (cat && cat !== "All" && item.category !== cat) return false;
    if (!q) return true;
    const haystack = [
      item.label,
      item.category,
      ...(Array.isArray(item.tags) ? item.tags : []),
      item.prompt,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}

export function listHolidayPacks() {
  return HOLIDAY_SCENE_PACKS;
}

export function getHolidayPack(id) {
  const target = String(id || "").trim();
  return HOLIDAY_SCENE_PACKS.find((p) => p.id === target) || null;
}

export function appendUniqueLine(existingText, newLine) {
  const addition = String(newLine ?? "").trim();
  const existing = String(existingText ?? "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!addition) return existing.join("\n");
  const lowerAdd = addition.toLowerCase();
  if (existing.some((line) => line.toLowerCase() === lowerAdd)) {
    return existing.join("\n");
  }
  return [...existing, addition].join("\n");
}

export function applyHolidayPackToState(pack, currentState = {}, options = {}) {
  if (!pack || !Array.isArray(pack.outfits) || !pack.outfits.length) {
    throw Error("Invalid holiday pack.");
  }
  const {
    outfitVariantIndex = 0,
    applyOutfit = true,
    applySetting = true,
    applyProps = true,
    applyLighting = true,
    applyPose = false,
    applyExpression = false,
    neutralizeStyleBias = false,
  } = options;

  const patch = {};
  const appliedSlots = [];

  if (applyOutfit) {
    const idx = Math.max(
      0,
      Math.min(pack.outfits.length - 1, Number(outfitVariantIndex) || 0),
    );
    patch.outfit = pack.outfits[idx].prompt;
    patch.outfitLabel = pack.outfits[idx].label;
    appliedSlots.push("outfit");
  }
  if (applySetting && pack.setting) {
    patch.setting = pack.setting;
    appliedSlots.push("setting");
  }
  if (applyProps && pack.props) {
    patch.props = pack.props;
    appliedSlots.push("props");
  }
  if (applyLighting && pack.lighting) {
    patch.lighting = pack.lighting;
    appliedSlots.push("lighting");
  }
  if (applyPose && pack.pose) {
    patch.pose = pack.pose;
    appliedSlots.push("pose");
  }
  if (applyExpression && pack.expression) {
    patch.expression = pack.expression;
    appliedSlots.push("expression");
  }
  if (neutralizeStyleBias) {
    patch.neutralizeStyleBias = true;
  }

  return {
    patch,
    appliedSlots,
    previousState: currentState,
  };
}
