const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const fs = require('fs');
const path = require('path');

const PLAYER_FILE = path.join(__dirname, 'player_data.json');
const STYLES_FILE = path.join(__dirname, 'breathing_styles.json');
const DEMONS_FILE = path.join(__dirname, 'Demons.json');
const bootTime = Math.floor(Date.now() / 1000);

const ActiveDuels = new Map(); 
const MoveCooldowns = new Map(); 
const PendingDuels = new Map(); 
const RecoveryTimers = new Map(); // Tracks auto-heal timers
const CurrentMissions = new Map(); // Tracks active missions
const MissionCooldowns = new Map(); // Tracks last mission time per user
const ActiveMissions = new Map(); // Tracks ongoing mission fights
const DemonAttackTimers = new Map(); // Demon attack cooldowns
const TrainingDuels = new Set(); // Tracks which duels are training (no recovery)

const styleColors = {
    "Sun": "🎴 Pitch Black", "Water": "🌊 Blue", "Thunder": "⚡ Yellow", "Flame": "🔥 Red",
    "Stone": "🪨 Gray", "Wind": "🌪️ Green", "Flower": "🌸 Light Pink", "Insect": "🦋 Lavender-Blue",
    "Serpent": "🐍 Lavender", "Love": "💖 Pink", "Sound": "💥 Amber", "Beast": "🐗 Indigo-Gray",
    "Mist": "🌫️ White", "Moon": "🌕 Pale Purple", "None": "🪙 Dull Steel"
};

const Ranks = [
    "Mizunoto (癸)", "Mizunoe (壬)", "Kanoto (辛)", "Kanoe (庚)", 
    "Tsuchinoto (己)", "Tsuchinoe (戊)", "Hinoto (丁)", "Hinoe (丙)", 
    "Kinoto (乙)", "Kinoe (甲)", "Hashira (柱)"
];

function getRankFromPowerLevel(pl) {
    const rankThresholds = [0, 50, 100, 200, 350, 550, 800, 1100, 1450, 1850, 2300];
    for (let i = rankThresholds.length - 1; i >= 0; i--) {
        if (pl >= rankThresholds[i]) return Ranks[i];
    }
    return Ranks[0];
}

function getMaxEnergy(powerLevel) {
    return 300 + Math.floor(powerLevel / 10) * 10; // +10 energy per 10 power levels
}

function initDatabases() {
    if (!fs.existsSync(PLAYER_FILE)) fs.writeFileSync(PLAYER_FILE, JSON.stringify({}, null, 2));
    if (!fs.existsSync(STYLES_FILE)) {
        console.error("❌ CRITICAL ERROR: breathing_styles.json missing!");
        process.exit(1);
    }
    if (!fs.existsSync(DEMONS_FILE)) {
        console.error("❌ CRITICAL ERROR: Demons.json missing!");
        process.exit(1);
    }
}
initDatabases();

function loadPlayerData() { 
    let db = JSON.parse(fs.readFileSync(PLAYER_FILE, 'utf8')); 
    for (let user in db) {
        // Update rank based on power level
        db[user].rank = getRankFromPowerLevel(db[user].powerLevel || 0);
        let currentMaxE = getMaxEnergy(db[user].powerLevel || 0);
        if (db[user].maxHp !== 150) db[user].maxHp = 150;
        if (db[user].maxEnergy !== currentMaxE) db[user].maxEnergy = currentMaxE;
        if (db[user].hp === undefined) db[user].hp = 150;
        if (db[user].energy === undefined) db[user].energy = currentMaxE;
        if (db[user].demons_killed === undefined) db[user].demons_killed = 0;
        if (db[user].lastMission === undefined) db[user].lastMission = 0;
    }
    return db;
}
function savePlayerData(data) { fs.writeFileSync(PLAYER_FILE, JSON.stringify(data, null, 2)); }
function loadStylesData() { return JSON.parse(fs.readFileSync(STYLES_FILE, 'utf8')); }
function loadDemonsData() { return JSON.parse(fs.readFileSync(DEMONS_FILE, 'utf8')); }

const client = new Client({
    authStrategy: new LocalAuth(),
    puppeteer: {
        executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-accelerated-2d-canvas', '--no-first-run']
    }
});

// 🍃 Auto-Recovery System (only for non-training/mission scenarios)
function scheduleRecovery(userId, targetChatId, isTrainingOrMission = false) {
    if (isTrainingOrMission) return; // No recovery during training or missions
    
    if (RecoveryTimers.has(userId)) clearTimeout(RecoveryTimers.get(userId));
    
    const timer = setTimeout(async () => {
        let db = loadPlayerData();
        if (!db[userId]) return;
        
        let maxE = getMaxEnergy(db[userId].powerLevel);
        let neededHealing = false;

        if (db[userId].hp < db[userId].maxHp) { db[userId].hp = db[userId].maxHp; neededHealing = true; }
        if (db[userId].energy < maxE) { db[userId].energy = maxE; neededHealing = true; }

        if (neededHealing) {
            savePlayerData(db);
            try {
                const contact = await client.getContactById(userId);
                const healMsg = `╭───────────────────────╮\n│ 🍃 *RECOVERY COMPLETE* 🍃\n╰───────────────────────╯\n@${userId.split('@')[0]}, your breathing has stabilized entirely.\n\n❤️ *HP:* ${db[userId].maxHp} / ${db[userId].maxHp}\n⚡ *Energy:* ${maxE} / ${maxE}`;
                await client.sendMessage(targetChatId, healMsg, { mentions: [contact] });
            } catch(e) {}
        }
        RecoveryTimers.delete(userId);
    }, 30000); // 30 seconds
    
    RecoveryTimers.set(userId, timer);
}

// 🎮 DEMON AI - Intelligent demon behavior
function getRandomDemonAIAction(demon, playerHp, playerMaxHp, demonHp, demonMaxHp, decapRate) {
    // Moon demons play smarter
    const isMoonDemon = demon.type.includes("Moon");
    
    // Use Demon Art if health is above 50% or if player is low
    let useArt = Math.random() < 0.6;
    if (isMoonDemon) {
        if (demonHp < demonMaxHp * 0.3) useArt = Math.random() < 0.8; // Desperate moon demons use arts more
        if (playerHp < playerMaxHp * 0.2) useArt = Math.random() < 0.9; // Aggressive when player weak
    }
    
    return {
        isArt: useArt,
        action: useArt ? `Blood Demon Art: ${["Rotating Discs", "Whip Strike", "Deadly Poison", "Regeneration Shield"][Math.floor(Math.random() * 4)]}` : "Perfect Block"
    };
}

// 🎯 MISSION GENERATION
function generateMission() {
    const demons = loadDemonsData();
    const locations = ["Asakusa District", "Mount Natagumo", "Infinity Train", "Red Light District", "Coastal Village", "Abandoned Temple", "Forest Depths", "Underground Ruins"];
    
    const demonTypes = ["normal", "moons"];
    const randomType = demonTypes[Math.floor(Math.random() * demonTypes.length)];
    const demonList = demons[randomType];
    const demon = demonList[Math.floor(Math.random() * demonList.length)];
    const location = locations[Math.floor(Math.random() * locations.length)];
    const hideIdentity = Math.random() < 0.4;
    
    return {
        demonId: demon.id,
        demonName: demon.name,
        demonType: demon.type,
        demonDmg: demon.dmg,
        demonCrit: demon.crit,
        demonQuote: demon.quote,
        location: location,
        hideIdentity: hideIdentity,
        demonHp: 200,
        maxDemonHp: 200,
        decapitationRate: 0
    };
}

// 🗡️ DEMON FIGHT INITIALIZATION
function initiateMissionFight(missionData) {
    missionData.startTime = Date.now();
    return missionData;
}

client.on('qr', (qr) => qrcode.generate(qr, { small: true }));
client.on('ready', () => console.log('✅ Combat Engine is active!'));

client.on('message', async (msg) => {
    if (msg.timestamp < bootTime) return;
    if (!msg.from.endsWith('@g.us')) return;

    const caption = msg.body ? msg.body.trim() : "";
    if (!caption.startsWith('#')) return;

    const lowerMsg = caption.toLowerCase();
    const sender = (msg.author && msg.author._serialized) ? msg.author._serialized : msg.author || msg.from;
    const now = Date.now();

    // ==========================================
    // 🛡️ COMMAND: #block
    // ==========================================
    if (lowerMsg === '#block') {
        let db = loadPlayerData();
        if (!db[sender]) return;

        if (!ActiveDuels.has(sender)) {
            await msg.reply("❌ Nobody is attacking you right now, bro.");
            return;
        }

        const activeAttack = ActiveDuels.get(sender);
        if (now > activeAttack.expiresAt) return; 

        clearTimeout(activeAttack.timeoutId);
        const attackerId = activeAttack.attackerId;
        ActiveDuels.delete(sender);

        const senderContact = await msg.getContact();
        const blockMsg = `╭───────────────────────╮\n│ 🛡️ *PERFECT PARRY!* 🛡️\n╰───────────────────────╯\n@${sender.split('@')[0]} expertly read the attack!\nSparks fly as the blades clash, neutralizing all damage! ✨`;
        await msg.reply(blockMsg, null, { mentions: [senderContact] });

        // Trigger recovery timers for both fighters (skip if training)
        const isTrainingDuel = TrainingDuels.has(sender);
        scheduleRecovery(sender, msg.from, isTrainingDuel);
        scheduleRecovery(attackerId, msg.from, isTrainingDuel);
        return;
    }

    // ==========================================
    // ⚔️ COMMAND: #start
    // ==========================================
    if (lowerMsg === '#start') {
        const contact = await msg.getContact();
        const username = contact.pushname || "Recruit";
        let db = loadPlayerData();
        
        if (!db[sender]) {
            const weapons = ["Standard Nichirin Sword", "Twin Blades", "Dual Cleavers"];
            db[sender] = {
                name: username, rank: "Mizunoto (癸)", hp: 150, maxHp: 150, 
                energy: 300, maxEnergy: 300, powerLevel: 15,
                style: "None", weapon: weapons[Math.floor(Math.random() * weapons.length)],
                money: 250, lastTrain: 0, lastDuelPartner: null, lastDuelTime: 0
            };
            savePlayerData(db);
        }

        const welcomeMessage = `╔════════════════════════╗
      ⚔️ *DEMON SLAYER CORPS* ⚔️
╚════════════════════════╝

Welcome to the final roster, *${db[sender].name}*!

━━━━━━━━━━━━━━━━━━━━━━━━
*📊 YOUR STATS:*
👤 *Slayer:* ${db[sender].name}
🎖️ *Rank:* ${db[sender].rank}
❤️ *HP:* ${db[sender].hp} / ${db[sender].maxHp}
⚡ *Energy:* ${db[sender].energy} / ${db[sender].maxEnergy}
🔥 *Power Level:* ${db[sender].powerLevel}
🌀 *Style:* ${db[sender].style}
━━━━━━━━━━━━━━━━━━━━━━━━

*🌀 CHOOSE YOUR BREATHING STYLE:*
👉 Type *#learn <style>* (e.g., _#learn Thunder_)

*⚔️ RISE IN POWER:*
👉 Type *#train* or tag a partner (e.g., _#train @buddy_)`;

        await msg.reply(welcomeMessage);
        return;
    }

    // ==========================================
    // 📊 COMMAND: #stats
    // ==========================================
    if (lowerMsg === '#stats') {
        let db = loadPlayerData();
        if (!db[sender]) return;

        const player = db[sender];
        const baseStyle = player.style.replace(" Breathing", "");
        const bladeColor = styleColors[baseStyle] || styleColors["None"];
        
        let unlockedForms = ["None"];
        const gameStyles = loadStylesData();

        if (gameStyles[baseStyle]) {
            unlockedForms = gameStyles[baseStyle]
                .filter(f => player.powerLevel >= f.req)
                .map(f => `✨ ${f.name} (💥 DMG: ${f.dmg})`);
            if (unlockedForms.length === 0) unlockedForms = ["None"];
        }

        const statsMessage = `╔════════════════════════╗
      📋 *SLAYER PROFILE*
╚════════════════════════╝
👤 *Name:* ${player.name} | 🎖️ *Rank:* ${player.rank}
❤️ *HP:* ${player.hp} / ${player.maxHp} 
⚡ *Energy:* ${player.energy} / ${player.maxEnergy}
🔥 *Power:* ${player.powerLevel}
💰 *Wallet:* ${player.money} Coins
🔪 *Demons Slain:* ${player.demons_killed}

🌀 *Style:* ${player.style} | 🎨 *Blade:* ${bladeColor}
🗡️ *Weapon:* ${player.weapon}

━━━━━━━━━━━━━━━━━━━━━━━━
*📖 UNLOCKED MOVES:*
${unlockedForms.join("\n")}
━━━━━━━━━━━━━━━━━━━━━━━━`;
        await msg.reply(statsMessage);
        return;
    }

    // ==========================================
    // � COMMAND: #learn (Learn Breathing Style)
    // ==========================================
    if (lowerMsg.startsWith('#learn')) {
        let db = loadPlayerData();
        if (!db[sender]) return;

        const args = caption.replace('#learn', '').trim();
        if (!args) {
            const gameStyles = loadStylesData();
            const availableStyles = Object.keys(gameStyles).join(", ");
            await msg.reply(`⚠️ Please specify a breathing style!\n\n🌀 *Available Styles:*\n${availableStyles}\n\n👉 Example: *#learn Thunder*`);
            return;
        }

        const gameStyles = loadStylesData();
        const requestedStyle = args.charAt(0).toUpperCase() + args.slice(1).toLowerCase();

        if (!gameStyles[requestedStyle]) {
            await msg.reply(`❌ *${requestedStyle}* is not a recognized breathing style.\n\n🌀 *Available Styles:*\n${Object.keys(gameStyles).join(", ")}`);
            return;
        }

        db[sender].style = `${requestedStyle} Breathing`;
        db[sender].powerLevel = Math.max(15, db[sender].powerLevel); // Minimum PL 15 to learn forms
        savePlayerData(db);

        const bladeColor = styleColors[requestedStyle] || styleColors["None"];
        let formsText = gameStyles[requestedStyle]
            .filter(f => db[sender].powerLevel >= f.req)
            .map(f => `✨ ${f.name} (Req PL: ${f.req}, DMG: ${f.dmg})`)
            .join("\n");
        
        if (!formsText) formsText = "None unlocked yet. Keep training to reach PL 15+";

        const learnMsg = `╭───────────────────────╮\n│ 🌀 *BREATHING MASTERY* 🌀\n╰───────────────────────╯\n\n🎖️ *You have learned ${requestedStyle} Breathing!*\n🎨 *Blade Color:* ${bladeColor}\n\n📖 *Unlocked Techniques:*\n${formsText}\n\n⚔️ Use forms in combat with: *#form name*\n💪 Train to unlock more powerful forms!`;
        await msg.reply(learnMsg);
        return;
    }

    // ==========================================
    // 📋 COMMAND: #help (Show All Commands)
    // ==========================================
    if (lowerMsg === '#help') {
        const helpMsg = `╔════════════════════════╗
      📖 *COMPLETE COMMANDS* 📖
╚════════════════════════╝

*⚔️ PLAYER COMMANDS:*
• *#start* - Initialize your profile
• *#stats* - View your stats & power level
• *#help* - Show this help menu
• *#board* - View leaderboard (all players)

*🌀 TRAINING COMMANDS:*
• *#learn <style>* - Learn a breathing style
• *#train* - Solo training (+1 PL, 5 min cooldown)
• *#train @player* - Challenge someone to training duel

*🎮 MISSION SYSTEM:*
• *#mission* - Get a random mission (2 min cooldown)
• *#accept* - Accept current mission
• *#flee* - Abandon mission
• *#demon* - Accept Upper Moon recruitment
• *#slash* - Basic demon attack
• *#first form: Name* - Use breathing form attack

*⚔️ COMBAT:*
• *#a* - Accept duel challenge
• *#slash* - Basic attack during duel
• *#form name* - Use breathing form attack
• *#block* - Parry incoming attack

*📊 PROGRESSION:*
0-50 PL = Mizunoto → 50-99 = Mizunoe → 100-199 = Kanoto → 200-349 = Kanoe → 350-549 = Tsuchinoto → 550-799 = Tsuchinoe → 800+ = Hashira+

⏱️ *IMPORTANT:*
Training duels have NO auto-recovery!
Missions have NO auto-recovery!
Regular duels recover after 30 seconds.`;
        await msg.reply(helpMsg);
        return;
    }

    // ==========================================
    // 🏆 COMMAND: #board (Leaderboard)
    // ==========================================
    if (lowerMsg === '#board') {
        let db = loadPlayerData();
        const players = Object.keys(db).map(userId => ({
            userId,
            name: db[userId].name,
            powerLevel: db[userId].powerLevel,
            rank: db[userId].rank,
            style: db[userId].style,
            demons: db[userId].demons_killed || 0
        })).sort((a, b) => b.powerLevel - a.powerLevel);

        let boardMsg = `╔════════════════════════╗
      🏆 *LEADERBOARD* 🏆
╚════════════════════════╝\n`;
        
        players.forEach((p, idx) => {
            const baseStyle = p.style.replace(" Breathing", "");
            const medal = idx === 0 ? "🥇" : idx === 1 ? "🥈" : idx === 2 ? "🥉" : "•";
            boardMsg += `${medal} *${idx + 1}. ${p.name}*\n   🔥 PL: ${p.powerLevel} | 🎖️ ${p.rank}\n   🌀 ${p.style || "None"} | 🔪 Demons: ${p.demons}\n\n`;
        });

        boardMsg += `━━━━━━━━━━━━━━━━━━━━━━━━\n_Updated live - Train hard to climb higher!_`;
        await msg.reply(boardMsg);
        return;
    }

    // ==========================================    // �🎮 COMMAND: #mission (Get a Mission)
    // ==========================================
    if (lowerMsg === '#mission') {
        let db = loadPlayerData();
        if (!db[sender]) return;

        const now = Date.now();
        const missionCooldown = 2 * 60 * 1000; // 2 minutes
        const timeSinceLastMission = now - (db[sender].lastMission || 0);

        if (timeSinceLastMission < missionCooldown) {
            const secondsLeft = Math.ceil((missionCooldown - timeSinceLastMission) / 1000);
            await msg.reply(`⏳ *Mission Board is Updating!* You can take a new mission in *${secondsLeft} seconds*.`);
            return;
        }

        const mission = generateMission();
        CurrentMissions.set(sender, mission);
        db[sender].lastMission = now;
        savePlayerData(db);

        let missionDesc = `╭───────────────────────╮\n│ 📜 *NEW MISSION* 📜\n╰───────────────────────╯\n\n📍 *Location:* ${mission.location}\n`;
        
        if (mission.hideIdentity) {
            missionDesc += `👹 *Target:* Unknown demon spotted in the area\n`;
        } else {
            missionDesc += `👹 *Target:* ${mission.demonName} (${mission.demonType})\n`;
        }

        missionDesc += `\n✨ *Objectives:*\n• Locate and eliminate the demon\n• Report back to the Demon Slayer Corps\n\n👉 Type *#accept* to embark on this mission!\n⏸️ Type *#decline* to refuse.`;

        await msg.reply(missionDesc);
        return;
    }

    // ==========================================
    // ✅ COMMAND: #accept (Accept Mission)
    // ==========================================
    if (lowerMsg === '#accept') {
        let db = loadPlayerData();
        if (!db[sender]) return;

        if (!CurrentMissions.has(sender)) {
            await msg.reply("⚠️ You don't have an active mission. Type *#mission* to get one.");
            return;
        }

        const mission = CurrentMissions.get(sender);
        const demonMission = initiateMissionFight(mission);
        ActiveMissions.set(sender, demonMission);

        let acceptMsg = `╭───────────────────────╮\n│ ⚔️ *MISSION STARTED!* ⚔️\n╰───────────────────────╯\n\nYou arrive at ${mission.location}...

The air grows cold. A dark shadow looms before you.

*"${mission.demonName}"* steps into the light!\n\n─────────────────────────\n💬 *The Demon Speaks:*\n"${mission.demonQuote}"\n─────────────────────────\n\n`;

        if (mission.demonType.includes("Moon")) {
            acceptMsg += `\n🌙 *SPECIAL OFFER:* This is an Upper Moon demon! You can become a demon yourself!\n👹 Type *#demon* to accept their offer and gain dark power!\n\n⚔️ Or refuse and fight with:\n*#slash* or your breathing forms (e.g., *#first form: ...*)`;
        } else {
            acceptMsg += `\n⚔️ *COMBAT INITIATED!* Attack the demon with:\n*#slash* or your breathing forms (e.g., *#first form: ...*)\n\n🏃 Type *#flee* to abandon the mission.`;
        }

        await msg.reply(acceptMsg);
        return;
    }

    // ==========================================
    // 🏃 COMMAND: #flee (Abandon Mission)
    // ==========================================
    if (lowerMsg === '#flee') {
        if (!ActiveMissions.has(sender)) {
            await msg.reply("⚠️ You're not in a mission, bro.");
            return;
        }

        const mission = ActiveMissions.get(sender);
        ActiveMissions.delete(sender);
        CurrentMissions.delete(sender);

        await msg.reply(`🏃 *COWARD'S RETREAT!* 🏃\n\nYou abandon your mission and flee from ${mission.demonName}!\n\nThe demon laughs as you disappear into the darkness... Dishonored!`);
        return;
    }

    // ==========================================
    // 👹 COMMAND: #demon (Accept Demon Recruitment)
    // ==========================================
    if (lowerMsg === '#demon') {
        let db = loadPlayerData();
        if (!db[sender]) return;

        if (!ActiveMissions.has(sender)) {
            await msg.reply("⚠️ You're not in a mission, bro.");
            return;
        }

        const mission = ActiveMissions.get(sender);
        if (!mission.demonType.includes("Moon")) {
            await msg.reply("❌ Only Upper Moons can turn you into a demon. This demon isn't special enough.");
            return;
        }

        ActiveMissions.delete(sender);
        CurrentMissions.delete(sender);

        db[sender].powerLevel += 25;
        db[sender].demons_killed += 1;
        db[sender].energy = db[sender].maxEnergy;
        savePlayerData(db);

        await msg.reply(`✨ *TRANSFORMATION!* ✨\n\n${mission.demonName} evaluates your strength and nods in approval.\n\n"You have potential, human. Join me, and together we shall find worthy opponents!"\n\n💪 *You have become a DEMON!*\n📈 *+25 Power Level gained!*\n🔪 *Upper Moon defeated!*`);
        return;
    }

    // ==========================================
    // ⚔️ COMMAND: #attack (Attack Demon in Mission)
    // ==========================================
    if (lowerMsg === '#attack' || lowerMsg === '#slash' || lowerMsg.startsWith('#first form:') || lowerMsg.startsWith('#second form:') || lowerMsg.startsWith('#thirteenth form:') || lowerMsg.startsWith('#seventh form:') || lowerMsg.startsWith('#ninth form:') || lowerMsg.startsWith('#fifth form:') || lowerMsg.startsWith('#final form:')) {
        let db = loadPlayerData();
        if (!db[sender]) return;

        // Check if this is a mission fight
        if (!ActiveMissions.has(sender)) {
            // This is a duel, not a mission - continue to regular duel logic below
        } else {
            // MISSION FIGHT LOGIC
            const mission = ActiveMissions.get(sender);
            const now = Date.now();

            if (db[sender].hp <= 0) {
                await msg.reply("💀 You are unconscious from blood loss. You cannot continue this fight.");
                return;
            }

            if (MoveCooldowns.has(sender)) {
                const nextAllowed = MoveCooldowns.get(sender) + 3000;
                if (now < nextAllowed) {
                    await msg.reply("⚠️ *Too fast!* Wait 3 seconds between moves.");
                    return;
                }
            }

            // Parse attack
            let attackDmg = 10; 
            let attackName = "Basic Nichirin Slash";
            let energyCost = 15; 

            if (lowerMsg !== '#slash' && lowerMsg !== '#attack') {
                energyCost = 40; 
                const rawFormInput = caption.replace('#', '').trim();
                const baseStyle = db[sender].style.replace(" Breathing", "");
                const gameStyles = loadStylesData();

                if (!gameStyles[baseStyle]) {
                    await msg.reply("⚠️ You do not possess a combat style for complex forms.");
                    return;
                }

                const formObj = gameStyles[baseStyle].find(f => f.name.toLowerCase() === rawFormInput.toLowerCase());
                if (!formObj) {
                    await msg.reply(`❌ That form does not exist in your breathing style.`);
                    return;
                }
                if (db[sender].powerLevel < formObj.req) {
                    await msg.reply(`🔒 Locked! Requires *PL ${formObj.req}* (You have *PL ${db[sender].powerLevel}*).`);
                    return;
                }

                attackDmg = formObj.dmg;
                attackName = `${db[sender].style}: ${formObj.name}`;
            }

            if (db[sender].energy < energyCost) {
                await msg.reply(`💨 *Fumble!* You're out of breath! (Requires ${energyCost} Energy, you have ${db[sender].energy})`);
                return;
            }

            db[sender].energy -= energyCost;
            MoveCooldowns.set(sender, now);

            // Apply damage to demon
            mission.decapitationRate += Math.min(100, attackDmg * 0.5);
            
            let isCrit = false;
            if (db[sender].hp <= 20) {
                attackDmg = Math.max(1, attackDmg - 2);
                isCrit = true;
            }

            savePlayerData(db);

            const senderContact = await msg.getContact();

            let battleResult = `╭───────────────────────╮\n│ 🗡️ *DEMON CLASH!* 🗡️\n╰───────────────────────╯\n\n@${sender.split('@')[0]} executes a devastating technique!\n\n🎭 *Move:* ${attackName}\n📉 *Damage:* -${attackDmg} HP\n🔪 *Decapitation Rate:* ${Math.round(mission.decapitationRate)}%\n\n`;

            if (mission.decapitationRate >= 100) {
                // VICTORY!
                ActiveMissions.delete(sender);
                CurrentMissions.delete(sender);
                db[sender].demons_killed += 1;
                db[sender].powerLevel += 10;
                db[sender].money += 500;
                savePlayerData(db);

                battleResult += `╭───────────────────────╮\n│ 🎉 *VICTORY!* 🎉\n╰───────────────────────╯\n\n${mission.demonName} lets out a final scream as the decapitation is complete!\n\n💫 *THE DEMON HAS BEEN SLAIN!*\n📈 *+10 Power Level*\n💰 *+500 Coins*\n🔪 *Demons Slain: ${db[sender].demons_killed}*`;

                await msg.reply(battleResult, null, { mentions: [senderContact] });
                return;
            }

            battleResult += `${mission.demonName} snarls in pain but quickly regenerates its wounds.\n\n⏳ *The demon is preparing its counter in 3 seconds...*`;

            await msg.reply(battleResult, null, { mentions: [senderContact] });

            // DEMON AI ATTACK - 3 seconds later
            setTimeout(async () => {
                if (!ActiveMissions.has(sender)) return; // Mission abandoned

                let dynamicDb = loadPlayerData();
                if (!dynamicDb[sender]) return;

                const demonAction = getRandomDemonAIAction(
                    { type: mission.demonType },
                    dynamicDb[sender].hp,
                    dynamicDb[sender].maxHp,
                    mission.maxDemonHp,
                    mission.maxDemonHp,
                    mission.decapitationRate
                );

                let demonMsg = `╭───────────────────────╮\n│ 👹 *DEMON COUNTER!* 👹\n╰───────────────────────╯\n\n${mission.demonName} launches a counterattack!\n\n⚔️ *Attack:* ${demonAction.action}\n`;

                if (demonAction.isArt) {
                    // Takes damage
                    const dmgTaken = Math.floor(mission.demonDmg + (mission.demonCrit * 100));
                    dynamicDb[sender].hp -= dmgTaken;
                    
                    demonMsg += `📉 *Damage Taken:* -${dmgTaken} HP\n❤️ *Your HP:* ${Math.max(0, dynamicDb[sender].hp)} / ${dynamicDb[sender].maxHp}`;

                    if (dynamicDb[sender].hp <= 0) {
                        ActiveMissions.delete(sender);
                        CurrentMissions.delete(sender);
                        dynamicDb[sender].hp = 0;
                        demonMsg += `\n\n╭───────────────────────╮\n│ ☠️ *DEFEAT!* ☠️\n╰───────────────────────╯\n\nYour vision fades to black. The demon stands victoriously over you.\n\n💀 *Mission Failed! You will recover in 10 minutes.*`;
                        
                        // Long recovery on mission loss
                        if (RecoveryTimers.has(sender)) clearTimeout(RecoveryTimers.get(sender));
                        const longRecovery = setTimeout(async () => {
                            let recoveryDb = loadPlayerData();
                            if (!recoveryDb[sender]) return;
                            recoveryDb[sender].hp = recoveryDb[sender].maxHp;
                            savePlayerData(recoveryDb);
                            try {
                                const contact = await client.getContactById(sender);
                                await client.sendMessage(msg.from, `🍃 *CRITICAL RECOVERY COMPLETE!* 🍃\n\n@${sender.split('@')[0]}, after 10 minutes of intensive breathing techniques, you have recovered.`, { mentions: [contact] });
                            } catch(e) {}
                            RecoveryTimers.delete(sender);
                        }, 10 * 60 * 1000); // 10 minutes
                        RecoveryTimers.set(sender, longRecovery);
                    } else {
                        demonMsg += `\n\n⚔️ *Prepare your next attack!* Type *#slash* or a breathing form!`;
                    }
                } else {
                    demonMsg += `🛡️ The demon perfectly blocks your attack!\nNo damage taken.`;
                }

                savePlayerData(dynamicDb);

                const senderContact = await msg.getContact();
                await msg.reply(demonMsg, null, { mentions: [senderContact] });
            }, 3000);

            return;
        }
    }

    // ==========================================
    // 🤝 COMMAND: #a (Accept Duel)
    // ==========================================
    if (lowerMsg === '#a') {
        let db = loadPlayerData();
        if (!db[sender]) return;

        if (!PendingDuels.has(sender)) {
            await msg.reply("⚠️ Nobody challenged you to a duel, bro.");
            return;
        }

        const duelReq = PendingDuels.get(sender);
        const challengerId = duelReq.challengerId;
        const isTraining = duelReq.isTraining || false;
        PendingDuels.delete(sender);

        if (!db[challengerId]) return;

        db[sender].powerLevel += 3;
        db[challengerId].powerLevel += 3;
        db[sender].energy = db[sender].maxEnergy;
        db[challengerId].energy = db[challengerId].maxEnergy;

        db[sender].activeTarget = challengerId;
        db[challengerId].activeTarget = sender;

        db[sender].lastDuelPartner = challengerId;
        db[sender].lastDuelTime = now;
        db[challengerId].lastDuelPartner = sender;
        db[challengerId].lastDuelTime = now;

        if (isTraining) {
            TrainingDuels.add(challengerId);
            TrainingDuels.add(sender);
        }

        savePlayerData(db);

        const senderContact = await msg.getContact();
        const chalContact = await client.getContactById(challengerId);
        const typeMsg = isTraining ? "(Training - No Recovery)" : "";

        await msg.reply(`⚔️ *DUEL ACCEPTED!* ⚔️ ${typeMsg}\n\n@${sender.split('@')[0]} and @${challengerId.split('@')[0]} clash blades!\n📈 Both slayers gained *+3 Power Level*!\n⚡ Energy fully restored!\n\n👉 Type: *#slash* or a form name to attack!`, null, { mentions: [senderContact, chalContact] });
        return;
    }

    // ==========================================
    // 🏋️ COMMAND: #train (Initiate or Solo)
    // ==========================================
    if (lowerMsg.startsWith('#train')) {
        let db = loadPlayerData();
        if (!db[sender]) return;

        let partnerId = null;
        let partnerContact = null;

        if (msg.hasQuotedMsg) {
            const quotedMsg = await msg.getQuotedMessage();
            partnerId = (quotedMsg.author && quotedMsg.author._serialized) ? quotedMsg.author._serialized : quotedMsg.author || quotedMsg.from;
            partnerContact = await client.getContactById(partnerId);
        } else {
            const mentions = await msg.getMentions();
            if (mentions.length > 0) {
                partnerContact = mentions[0];
                partnerId = partnerContact.id._serialized;
            }
        }

        if (partnerId && partnerContact) {
            if (partnerId === sender) {
                await msg.reply("💀 Stop sparring with your mirror, bro.");
                return;
            }
            if (!db[partnerId]) {
                await msg.reply("⚠️ That user hasn't registered a profile yet via *#start*!");
                return;
            }

            if (db[sender].lastDuelPartner === partnerId && (now - db[sender].lastDuelTime) < 30000) {
                await msg.reply("⏳ *Exhaustion!* You just fought this person. Wait 30 seconds before challenging them again.");
                return;
            }

            PendingDuels.set(partnerId, { challengerId: sender, expiresAt: now + 60000, isTraining: true });
            const senderContact = await msg.getContact();
            await msg.reply(`⚔️ *TRAINING DUEL REQUEST!* ⚔️\n\n@${sender.split('@')[0]} wants to spar with @${partnerId.split('@')[0]}!\n👉 Target must reply to this chat with *#a* to accept!\n\n(Training duels have no auto-recovery)`, null, { mentions: [senderContact, partnerContact] });
            return;
        }

        const COOLDOWN_MS = 5 * 60 * 1000; 
        const timeLeft = db[sender].lastTrain + COOLDOWN_MS - now;
        if (timeLeft > 0) {
            await msg.reply(`⏳ Your lungs need structural rest. Wait *${Math.ceil(timeLeft / 1000)} seconds*.`);
            return;
        }

        db[sender].powerLevel += 1;
        db[sender].energy -= 20; // Solo training consumes some energy
        db[sender].lastTrain = now;
        savePlayerData(db);
        
        await msg.reply(`🏋️ *Solo Kata Complete!* *+1 Power Level* gained.`);
        scheduleRecovery(sender, msg.from); // Starts the 30s auto-heal
        return;
    }

    // ==========================================
    // ⚔️ REAL-TIME OFFENSIVE ACTIONS
    // ==========================================
    const isSlash = lowerMsg === '#slash';
    const isForm = lowerMsg.startsWith('#first form:') || lowerMsg.startsWith('#second form:') || lowerMsg.startsWith('#thirteenth form:') || lowerMsg.startsWith('#seventh form:') || lowerMsg.startsWith('#ninth form:') || lowerMsg.startsWith('#fifth form:') || lowerMsg.startsWith('#final form:');

    if (isSlash || isForm) {
        let db = loadPlayerData();
        if (!db[sender]) return;

        const targetId = db[sender].activeTarget;
        if (!targetId || !db[targetId]) {
            await msg.reply("⚠️ You have no active duel. Challenge someone with *#train* and wait for them to accept!");
            return;
        }

        if (db[sender].hp <= 0) {
            await msg.reply("💀 You are unconscious, bro. You can't attack.");
            return;
        }

        if (MoveCooldowns.has(sender)) {
            const nextAllowed = MoveCooldowns.get(sender) + 3000;
            if (now < nextAllowed) {
                await msg.reply("⚠️ *Too fast!* Wait 3 seconds between moves.");
                return;
            }
        }

        let attackDmg = 10; 
        let attackName = "Basic Nichirin Slash";
        let energyCost = 15; 

        if (isForm) {
            energyCost = 40; 
            const rawFormInput = caption.replace('#', '').trim();
            const baseStyle = db[sender].style.replace(" Breathing", "");
            const gameStyles = loadStylesData();

            if (!gameStyles[baseStyle]) {
                await msg.reply("⚠️ You do not possess a combat style capable of executing complex forms.");
                return;
            }

            const formObj = gameStyles[baseStyle].find(f => f.name.toLowerCase() === rawFormInput.toLowerCase());
            if (!formObj) {
                await msg.reply(`❌ That specific form does not exist in your current breathing archive.`);
                return;
            }
            if (db[sender].powerLevel < formObj.req) {
                await msg.reply(`🔒 Locked! Requires *PL ${formObj.req}* (You have *PL ${db[sender].powerLevel}*).`);
                return;
            }

            attackDmg = formObj.dmg;
            attackName = `${db[sender].style}: ${formObj.name}`;
        }

        if (db[sender].energy < energyCost) {
            await msg.reply(`💨 *Fumble!* You are completely out of breath and dropped your sword! (Requires ${energyCost} Energy, you have ${db[sender].energy})`);
            return;
        }

        db[sender].energy -= energyCost;
        MoveCooldowns.set(sender, now);

        let isCrit = false;
        if (db[sender].hp <= 20) {
            attackDmg = Math.max(1, attackDmg - 2);
            isCrit = true;
        }

        savePlayerData(db);
        const isTrainingDuel = TrainingDuels.has(sender);
        scheduleRecovery(sender, msg.from, isTrainingDuel); // No recovery during training

        const senderContact = await msg.getContact();
        const targetContact = await client.getContactById(targetId);

        const timeoutId = setTimeout(async () => {
            if (ActiveDuels.has(targetId) && ActiveDuels.get(targetId).timeoutId === timeoutId) {
                ActiveDuels.delete(targetId);
                
                let dynamicDb = loadPlayerData();
                if (!dynamicDb[targetId]) return;

                dynamicDb[targetId].hp -= attackDmg;
                if (dynamicDb[targetId].hp < 0) dynamicDb[targetId].hp = 0;
                savePlayerData(dynamicDb);
                
                const isTrainingDuel = TrainingDuels.has(targetId);
                if (isTrainingDuel && dynamicDb[targetId].hp <= 0) {
                    ActiveDuels.delete(targetId);
                    TrainingDuels.delete(targetId);
                    TrainingDuels.delete(sender);
                }
                scheduleRecovery(targetId, msg.from, isTrainingDuel);

                let hitMsg = `╭───────────────────────╮\n│ 🩸 *DEVASTATING STRIKE!* 🩸\n╰───────────────────────╯\n@${targetId.split('@')[0]} was too slow to react!\n\n🎭 *Technique:* ${attackName}\n📉 *Damage:* -${attackDmg} HP\n❤️ *Target HP:* ${dynamicDb[targetId].hp} / ${dynamicDb[targetId].maxHp}`;
                
                if (dynamicDb[targetId].hp === 0) {
                    const isTrainingDuel = TrainingDuels.has(targetId);
                    if (isTrainingDuel) {
                        hitMsg += `\n\n╭───────────────────────╮\n│ 🏳️ *TRAINING MATCH OVER!* 🏳️\n╰───────────────────────╯\n@${targetId.split('@')[0]} has been defeated!\n\nBoth combatants rest their blades.`;
                    } else {
                        hitMsg += `\n\n╭───────────────────────╮\n│ ☠️ *TOTAL DEFEAT!* ☠️\n╰───────────────────────╯\n@${targetId.split('@')[0]}'s vision fades to black. They collapse to the ground, entirely incapacitated.`;
                    }
                }

                await client.sendMessage(msg.from, hitMsg, { mentions: [targetContact] });
            }
        }, 3000);

        ActiveDuels.set(targetId, {
            attackerId: sender,
            dmg: attackDmg,
            moveName: attackName,
            expiresAt: now + 3000,
            timeoutId: timeoutId
        });

        let battleAlert = `╭───────────────────────╮\n│ ⚔️ *COMBAT INITIATED!* ⚔️\n╰───────────────────────╯\n@${sender.split('@')[0]} lunges at @${targetId.split('@')[0]}!\n\n🎭 *Move:* ${attackName}\n💨 *Cost:* -${energyCost} Energy\n\n⏳ @${targetId.split('@')[0]}, you have *3 SECONDS*!\n👉 Type *#block* or take *${attackDmg} DMG*!`;
        if (isCrit) battleAlert = `🩸 *CRITICAL CONDITION!* @${sender.split('@')[0]} is heavily bleeding. Damage reduced!\n\n` + battleAlert;

        await msg.reply(battleAlert, null, { mentions: [senderContact, targetContact] });
        return;
    }
});

console.log('🚀 Edge Sandbox Process Bootstrapped Successfully.');
client.initialize();