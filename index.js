const { Client, GatewayIntentBits, Partials, Events, ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, REST, Routes, SlashCommandBuilder } = require('discord.js');
const { joinVoiceChannel, getVoiceConnection, VoiceConnectionStatus } = require('@discordjs/voice');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers // 멤버 전체 목록을 가져오기 위한 권한
    ],
    partials: [Partials.Channel]
});

// 데이터 파일 경로 (알림 채널 저장용)
const DATA_FILE = path.join(__dirname, 'data.json');
// 배신 기록 저장용 파일 경로
const BETRAY_FILE = path.join(__dirname, 'betrayals.json');
// 면제자 명단 저장용 파일 경로
const IMMUNE_FILE = path.join(__dirname, 'immune.json');
// 누적 배신 횟수 저장용 파일 경로
const BETRAY_COUNTS_FILE = path.join(__dirname, 'betray_counts.json');
// 누적 미접속 시간 저장용 파일 경로
const BETRAY_TOTAL_MS_FILE = path.join(__dirname, 'betray_total_ms.json');
// 관리자 권한 저장용 파일 경로
const ADMIN_FILE = path.join(__dirname, 'admins.json');

// 오토 무음 감지 시스템 상태
let monitoredChannels = new Map(); // { guildId: channelId }
let autoMonitorIntervals = new Map(); // { guildId: setIntervalID }
let lastSpoke = new Map(); // { userId: timestamp }

// 영구 메모리: 배신(통화방 나간) 시간 기록 { userId: timestamp }
let betrayRecords = new Map();
// 영구 메모리: 면제자(감시 제외) 명단 Set
let immuneUsers = new Set();
// 영구 메모리: 누적 배신 횟수기록 { userId: count }
let betrayCounts = new Map();
// 영구 메모리: 누적 미접속 시간(ms) { userId: totalMs }
let betrayTotalMs = new Map();
// 영구 메모리: 관리자 목록 Set
let adminUsers = new Set();

// 설정 데이터 { guildId: channelId }
let settings = {};

// 설정 로드
if (fs.existsSync(DATA_FILE)) {
    try {
        settings = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    } catch (e) {
        console.error('설정 파일을 읽는 중 오류 발생:', e);
    }
}

// 배신 기록 로드
if (fs.existsSync(BETRAY_FILE)) {
    try {
        const stored = JSON.parse(fs.readFileSync(BETRAY_FILE, 'utf8'));
        betrayRecords = new Map(Object.entries(stored));
    } catch (e) {
        console.error('배신 기록 파일을 읽는 중 오류 발생:', e);
    }
}

// 면제 명단 로드
if (fs.existsSync(IMMUNE_FILE)) {
    try {
        const stored = JSON.parse(fs.readFileSync(IMMUNE_FILE, 'utf8'));
        immuneUsers = new Set(stored);
    } catch (e) {
        console.error('면제 명단 파일을 읽는 중 오류 발생:', e);
    }
}

// 누적 배신 횟수 로드
if (fs.existsSync(BETRAY_COUNTS_FILE)) {
    try {
        const stored = JSON.parse(fs.readFileSync(BETRAY_COUNTS_FILE, 'utf8'));
        betrayCounts = new Map(Object.entries(stored));
    } catch (e) {
        console.error('누적 배신 횟수 파일을 읽는 중 오류 발생:', e);
    }
}

// 누적 미접속 시간 로드
if (fs.existsSync(BETRAY_TOTAL_MS_FILE)) {
    try {
        const stored = JSON.parse(fs.readFileSync(BETRAY_TOTAL_MS_FILE, 'utf8'));
        betrayTotalMs = new Map(Object.entries(stored).map(([k, v]) => [k, Number(v)]));
    } catch (e) {
        console.error('누적 미접속 시간 파일을 읽는 중 오류 발생:', e);
    }
}

// 관리자 목록 로드
if (fs.existsSync(ADMIN_FILE)) {
    try {
        const stored = JSON.parse(fs.readFileSync(ADMIN_FILE, 'utf8'));
        adminUsers = new Set(stored);
    } catch (e) {
        console.error('관리자 파일을 읽는 중 오류 발생:', e);
    }
}

// 설정 저장
function saveSettings() {
    fs.writeFileSync(DATA_FILE, JSON.stringify(settings, null, 2));
}

// 배신 기록 저장
function saveBetrayals() {
    const obj = Object.fromEntries(betrayRecords);
    fs.writeFileSync(BETRAY_FILE, JSON.stringify(obj, null, 2));
}

// 면제 명단 저장
function saveImmune() {
    fs.writeFileSync(IMMUNE_FILE, JSON.stringify([...immuneUsers], null, 2));
}

// 누적 배신 횟수 저장
function saveBetrayCounts() {
    const obj = Object.fromEntries(betrayCounts);
    fs.writeFileSync(BETRAY_COUNTS_FILE, JSON.stringify(obj, null, 2));
}

// 누적 미접속 시간 저장
function saveBetrayTotalMs() {
    const obj = Object.fromEntries(betrayTotalMs);
    fs.writeFileSync(BETRAY_TOTAL_MS_FILE, JSON.stringify(obj, null, 2));
}

// 관리자 목록 저장
function saveAdmins() {
    fs.writeFileSync(ADMIN_FILE, JSON.stringify([...adminUsers], null, 2));
}

// 시간 포맷 생성 함수
function formatDuration(ms) {
    const seconds = Math.floor((ms / 1000) % 60);
    const minutes = Math.floor((ms / (1000 * 60)) % 60);
    const hours = Math.floor((ms / (1000 * 60 * 60)) % 24);
    const days = Math.floor(ms / (1000 * 60 * 60 * 24));

    let result = '';
    if (days > 0) result += `${days}일 `;
    if (hours > 0) result += `${hours}시간 `;
    if (minutes > 0) result += `${minutes}분 `;
    if (seconds > 0) result += `${seconds}초`;
    
    return result.trim() || '방금';
}

// 슬래시 명령어 정의
const slashCommands = [
    new SlashCommandBuilder()
        .setName('배신랭킹')
        .setDescription('누적 미접속 시간 기준 배신자 랭킹을 확인합니다. (본인에게만 보임)'),
    new SlashCommandBuilder()
        .setName('내배신')
        .setDescription('내 배신 통계를 확인합니다. (본인에게만 보임)'),
].map(cmd => cmd.toJSON());

client.once(Events.ClientReady, async c => {
    console.log(`\n✅ 준비 완료! 로그인된 봇: ${c.user.tag}`);
    console.log('✅ 디스코드 서버 채팅창에 "!배신채널" 이라고 치면 알림 채널이 설정됩니다.\n');

    // 슬래시 명령어 등록
    try {
        const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
        // 전체 글로벌 등록 (최대 1시간 소요, 빠른 테스트는 guild 등록 권장)
        // 길드별 즉시 등록을 원하면 아래 globalCommands 대신 guildCommands 사용
        await rest.put(
            Routes.applicationCommands(c.user.id),
            { body: slashCommands }
        );
        console.log('✅ 슬래시 명령어(/배신랭킹, /내배신) 등록 완료!');
    } catch (err) {
        console.error('슬래시 명령어 등록 오류:', err);
    }
});

client.on(Events.MessageCreate, async message => {
    if (message.author.bot) return;

    // 관리자(방장) 전용 명령어 목록
    const adminCommands = ['!배신채널', '!자동감시 시작', '!자동감시 종료', '!싹다배신', '!검문', '!절대면제', '!면제취소', '!관리자추가', '!관리자삭제', '!배신초기화'];
    const isAdminCmd = adminCommands.some(cmd => message.content.startsWith(cmd));
    
    if (isAdminCmd) {
        if (adminUsers.size === 0) {
            // 아무도 관리자가 없을 때 이 명령어들 중 하나를 처음으로 쓰는 사람이 최초 관리자가 됨
            adminUsers.add(message.author.id);
            saveAdmins();
            message.reply(`👑 <@${message.author.id}> 님이 서버의 **최초 권한자(마스터)**로 등록되었습니다!\n이제 봇의 핵심 명령어들을 통제할 수 있습니다. 방금 입력하신 명령어를 한 번 더 입력해주세요!`);
            return;
        } else if (!adminUsers.has(message.author.id)) {
            return message.reply("⛔ **접근 거부:** 이 명령어는 허가받은 관리자(마스터)만 사용할 수 있습니다!");
        }
    }

    if (message.content.startsWith('!관리자추가')) {
        const targetMember = message.mentions.members.first();
        if (!targetMember) return message.reply("대상을 멘션(@유저명)해 주세요.");
        adminUsers.add(targetMember.user.id);
        saveAdmins();
        return message.reply(`✅ <@${targetMember.user.id}> 님이 관리자로 임명되었습니다.`);
    }

    if (message.content.startsWith('!관리자삭제')) {
        const targetMember = message.mentions.members.first();
        if (!targetMember) return message.reply("대상을 멘션(@유저명)해 주세요.");
        adminUsers.delete(targetMember.user.id);
        saveAdmins();
        return message.reply(`❌ <@${targetMember.user.id}> 님의 관리자 권한이 박탈되었습니다.`);
    }

    // 배신 알림 채팅방 설정 명령어
    if (message.content === '!배신채널') {
        settings[message.guild.id] = message.channel.id;
        saveSettings();
        message.reply(`🚨 앞으론 이 채널에 배신자들의 활동 기록을 낱낱이 알리겠습니다!`);
    }

    // 오토 무음 감지 시스템 시작
    if (message.content === '!자동감시 시작') {
        const channel = message.member.voice?.channel;
        if (!channel) return message.reply("🚨 본인이 먼저 통화방에 들어가 있어야 감시 카메라를 설치할 수 있습니다!");

        const connection = joinVoiceChannel({
            channelId: channel.id,
            guildId: channel.guild.id,
            adapterCreator: channel.guild.voiceAdapterCreator,
            selfDeaf: false, 
            selfMute: true 
        });

        connection.on(VoiceConnectionStatus.Ready, () => {
            message.reply(`📡 <#${channel.id}> 에 봇이 성공적으로 침투했습니다!\n지금부터 **[오토 무음 감지 시스템]**을 가동합니다. 누구든 15분 동안 말 한마디 안 하면 자동으로 불심 검문을 받게 됩니다.`);
        });

        const receiver = connection.receiver;
        const now = Date.now();
        channel.members.forEach(m => {
            if (!m.user.bot) {
                lastSpoke.set(m.user.id, now);
            }
        });

        receiver.speaking.on('start', userId => {
            if (!immuneUsers.has(userId)) {
                lastSpoke.set(userId, Date.now());
            }
        });

        if (autoMonitorIntervals.has(channel.guild.id)) {
            clearInterval(autoMonitorIntervals.get(channel.guild.id));
        }
        
        const guildId = channel.guild.id;
        monitoredChannels.set(guildId, channel.id);
        const fallbackChannelId = message.channel.id;

        const interval = setInterval(async () => {
            const checkTime = Date.now();
            const MAX_SILENCE_MS = 15 * 60 * 1000; // 15분
            
            try {
                const currentChannel = await client.channels.fetch(channel.id);
                if (!currentChannel || !currentChannel.members.size) return;

                currentChannel.members.forEach(member => {
                    if (member.user.bot || immuneUsers.has(member.user.id)) return;
                    
                    if (!lastSpoke.has(member.user.id)) {
                        lastSpoke.set(member.user.id, checkTime); // 새로 들어온 사람 등록
                    }

                    const last = lastSpoke.get(member.user.id);
                    
                    if (checkTime - last >= MAX_SILENCE_MS) {
                        triggerAutoInspection(member, settings[guildId] || fallbackChannelId);
                        lastSpoke.set(member.user.id, checkTime); // 유예시간 주기
                    }
                });
            } catch (e) {
                console.error('자동 감시 에러', e);
            }
        }, 60000); // 1분 주기로 체크

        autoMonitorIntervals.set(channel.guild.id, interval);
    }

    // 자동 감시 종료
    if (message.content === '!자동감시 종료') {
        const connection = getVoiceConnection(message.guild.id);
        if (connection) {
            connection.destroy();
        }
        if (autoMonitorIntervals.has(message.guild.id)) {
            clearInterval(autoMonitorIntervals.get(message.guild.id));
            autoMonitorIntervals.delete(message.guild.id);
        }
        monitoredChannels.delete(message.guild.id);
        message.reply("🛑 [오토 무음 감지 시스템] 가동을 중지하고 철수합니다.");
    }

    // 통화방에 없는 모든 사람을 배신 처리
    if (message.content === '!싹다배신') {
        try {
            message.reply(`수배 전단을 뿌리는 중입니다... 잠시만 기다려주세요!`);
            await message.guild.members.fetch(); // 서버 전체 멤버 불러오기
            let count = 0;
            const now = Date.now();

            message.guild.members.cache.forEach(member => {
                // 봇이 아니고, 통화방에 없으며, 면제자가 아닌 경우만
                if (!member.user.bot && !member.voice.channelId && !immuneUsers.has(member.user.id)) {
                    betrayRecords.set(member.user.id, now);
                    count++;
                }
            });

            saveBetrayals();
            message.channel.send(`🔥 지금 이 시간부로 통화방에 없는 **${count}명**을 전부 '배신자'로 간주하여 감시를 시작합니다.`);
        } catch (error) {
            console.error('멤버 정보를 가져오는 중 오류 발생:', error);
            message.channel.send(`❌ 불러오기 실패! 디스코드 개발자 포털에서 봇의 **Server Members Intent** 권한을 켜셨는지 확인해 주세요.`);
        }
    }

    // 면제권 부여 (본인 또는 타인 대상)
    if (message.content.startsWith('!절대면제')) {
        const targetUser = message.mentions.users.first() || message.author;

        immuneUsers.add(targetUser.id);
        saveImmune();
        
        // 만약 수배중(betrayRecords)에 해당 유저가 있다면 삭제
        if (betrayRecords.has(targetUser.id)) {
            betrayRecords.delete(targetUser.id);
            saveBetrayals();
        }
        
        message.reply(`👑 <@${targetUser.id}> 님에게 **절대 면제권**이 부여되었습니다. 이제부터 봇이 당사자의 통화방 입/퇴장을 철저히 무시합니다.`);
    }

    // 면제권 박탈 (본인 또는 타인 대상)
    if (message.content.startsWith('!면제취소')) {
        const targetUser = message.mentions.users.first() || message.author;

        immuneUsers.delete(targetUser.id);
        saveImmune();
        message.reply(`📉 <@${targetUser.id}> 님의 **절대 면제권**이 박탈되었습니다. 이제 다시 감시 대상입니다.`);
    }

    // 하드웨어 불심 검문 
    if (message.content.startsWith('!검문')) {
        const targetMember = message.mentions.members.first();
        if (!targetMember) return message.reply("🚨 꼼수가 의심되는 대상을 멘션(@유저명)해 주세요! 예: `!검문 @아무개`");
        if (targetMember.user.bot) return message.reply("🤖 봇은 무고합니다 (하드웨어 개념 없음).");
        if (!targetMember.voice.channelId) return message.reply("🤷‍♂️ 그 사람은 지금 통화방에 없습니다.");
        if (immuneUsers.has(targetMember.user.id)) return message.reply("👑 면제자는 검문 대상이 아닙니다.");

        const embed = {
            color: 0xFF2A2A,
            title: '💣 하드웨어 꼼수 불심 검문 발령 💣',
            description: `**1분 안에 아래 [생존 확인] 버튼을 누르지 않으면, 통화방에서 강제 추방(강퇴)되며 즉시 배신신 스택 1회가 쌓입니다!**\n\n하드웨어 헤드셋을 끄고 자리를 비웠다면 알림 소리를 듣지 못하겠죠? 😈`,
            thumbnail: { url: targetMember.user.displayAvatarURL({ dynamic: true }) },
            timestamp: new Date()
        };

        const confirmBtn = new ButtonBuilder()
            .setCustomId('survive')
            .setLabel('🙋‍♂️ 살려주세요! (눌러서 생존 신고)')
            .setStyle(ButtonStyle.Danger);

        const row = new ActionRowBuilder().addComponents(confirmBtn);

        try {
            const inspectionMsg = await message.channel.send({
                content: `🚨 **검문 시작:** ${targetMember.displayName}`,
                embeds: [embed],
                components: [row]
            });

            // 1분 카운트다운 시작
            const collector = inspectionMsg.createMessageComponentCollector({
                componentType: ComponentType.Button,
                time: 60000 
            });

            collector.on('collect', async i => {
                if (i.customId === 'survive') {
                    if (i.user.id !== targetMember.user.id) {
                        await i.reply({ content: `👮‍♂️ 대리 출석은 불법입니다! **${targetMember.displayName}** 님이 직접 눌러야 합니다.`, ephemeral: true });
                        return;
                    }
                    // 생존 성공
                    await i.update({
                        content: `✅ **${targetMember.displayName}** 님은 양심적으로 모니터 앞에 있는 것이 확인되었습니다! (검문 무사 통과 🎉)`,
                        embeds: [],
                        components: []
                    });
                    collector.stop('survived');
                }
            });

            collector.on('end', async (collected, reason) => {
                if (reason !== 'survived') {
                    await inspectionMsg.edit({
                        content: `💥 **검문 실패!** **${targetMember.displayName}** 님이 1분 내에 응답하지 않았습니다! 자리를 비운 것이 확실하므로 응징을 시작합니다.`,
                        embeds: [],
                        components: []
                    }).catch(console.error);

                    if (targetMember.voice.channelId) {
                        targetMember.voice.disconnect("불심 검문(하드웨어 음소거) 실패")
                            .then(() => {
                                // 강제퇴장 당하면 voiceStateUpdate 이벤트가 트리거 되면서 알아서 배신 알람 전송 + 스택 올라감!
                            })
                            .catch(err => {
                                console.error(err);
                                message.channel.send("❌ 강제 퇴장 실패! 봇의 권한 설정에서 `멤버 연결 끊기` 권한이 있는지 확인해 주세요.");
                            });
                    } else {
                        message.channel.send("🙄 통화방에는 이미 없군요. 도망친 속도만큼은 인정해 드립니다.");
                    }
                }
            });
        } catch (error) {
            console.error('검문 메시지 생성 오류:', error);
        }
    }

    // 배신 기록 초기화 (관리자 전용)
    if (message.content.startsWith('!배신초기화')) {
        const targetMember = message.mentions.members.first();

        // 전체 초기화
        if (!targetMember) {
            if (!message.content.includes('전체')) {
                return message.reply('사용법:\n`!배신초기화 전체` - 모든 유저 기록 초기화\n`!배신초기화 @유저` - 특정 유저 기록 초기화');
            }
            betrayTotalMs.clear();
            betrayCounts.clear();
            betrayRecords.clear();
            saveBetrayTotalMs();
            saveBetrayCounts();
            saveBetrayals();
            return message.reply('🗑️ **전체 배신 기록**이 모두 초기화되었습니다. 이제 다들 새 출발입니다!');
        }

        // 특정 유저 초기화
        const uid = targetMember.user.id;
        betrayTotalMs.delete(uid);
        betrayCounts.delete(uid);
        betrayRecords.delete(uid);
        saveBetrayTotalMs();
        saveBetrayCounts();
        saveBetrayals();
        return message.reply(`🗑️ <@${uid}> 님의 배신 기록이 초기화되었습니다.`);
    }
});

// ─── 슬래시 명령어 처리 ───────────────────────────────────────
client.on(Events.InteractionCreate, async interaction => {
    if (!interaction.isChatInputCommand()) return;

    // /배신랭킹
    if (interaction.commandName === '배신랭킹') {
        await interaction.deferReply({ ephemeral: true });

        const now = Date.now();
        const combinedMap = new Map(betrayTotalMs);

        betrayRecords.forEach((leaveTime, userId) => {
            const ongoingMs = now - leaveTime;
            const prev = combinedMap.get(userId) || 0;
            combinedMap.set(userId, prev + ongoingMs);
        });

        if (combinedMap.size === 0) {
            return interaction.editReply('🏆 아직 배신신이 단 한 명도 없습니다! 다들 의리가 넘치네요.');
        }

        const sorted = [...combinedMap.entries()].sort((a, b) => b[1] - a[1]);
        const top10 = sorted.slice(0, 10);
        let rankText = '';

        top10.forEach(([userId, totalMs], index) => {
            let medal = '🏅';
            if (index === 0) medal = '🥇';
            else if (index === 1) medal = '🥈';
            else if (index === 2) medal = '🥉';

            let titleStr = '';
            if (index === 0) titleStr = '**[👑 배신신]** ';
            else if (index === 1) titleStr = '**[🔥 악질 배신러]** ';
            else if (index === 2) titleStr = '**[🏃 상습 배신범]** ';
            else titleStr = '**[💀 배신자]** ';

            rankText += `${medal} **${index + 1}위** : <@${userId}> ${titleStr}- **${formatDuration(totalMs)}**\n`;
        });

        const embed = {
            color: 0xFFD700,
            title: '🏆 명예의 배신신 랭킹 🏆',
            description: `이곳은 통화방을 가장 오래 저버린 위대한 배신신들의 전당입니다.\n\n${rankText}`,
            footer: { text: '기준: 누적 미접속 시간 | 본인에게만 보임 👁️' },
            timestamp: new Date()
        };

        return interaction.editReply({ embeds: [embed] });
    }

    // /내배신
    if (interaction.commandName === '내배신') {
        await interaction.deferReply({ ephemeral: true });

        const userId = interaction.user.id;
        const now = Date.now();

        const ongoingMs = betrayRecords.has(userId) ? now - betrayRecords.get(userId) : 0;
        const totalMs = (betrayTotalMs.get(userId) || 0) + ongoingMs;
        const count = betrayCounts.get(userId) || 0;

        if (totalMs === 0 && count === 0) {
            return interaction.editReply(`✅ 배신 기록이 없습니다! 의리왕이시네요 👑`);
        }

        const combinedMap = new Map(betrayTotalMs);
        betrayRecords.forEach((leaveTime, uid) => {
            const ms = now - leaveTime;
            combinedMap.set(uid, (combinedMap.get(uid) || 0) + ms);
        });
        const sorted = [...combinedMap.entries()].sort((a, b) => b[1] - a[1]);
        const rank = sorted.findIndex(([uid]) => uid === userId) + 1;

        let titleStr = '';
        if (rank === 1) titleStr = '**[👑 배신신]** ';
        else if (rank === 2) titleStr = '**[🔥 악질 배신러]** ';
        else if (rank === 3) titleStr = '**[🏃 상습 배신범]** ';
        else titleStr = '**[💀 배신자]** ';

        const embed = {
            color: 0xFF4500,
            title: `📋 ${interaction.user.username}님의 배신 리포트`,
            thumbnail: { url: interaction.user.displayAvatarURL({ dynamic: true }) },
            fields: [
                { name: '칭호', value: titleStr, inline: true },
                { name: '현재 랭킹', value: `**${rank}위** / ${combinedMap.size}명`, inline: true },
                { name: '누적 미접속 시간', value: `**${formatDuration(totalMs)}**`, inline: false },
                { name: '총 배신 횟수', value: `**${count}회**`, inline: true },
                { name: '현재 배신 중', value: ongoingMs > 0 ? `⚠️ **배신 중!** (${formatDuration(ongoingMs)})` : '✅ 통화방에 있음', inline: true },
            ],
            footer: { text: '본인에게만 보임 👁️' },
            timestamp: new Date()
        };

        return interaction.editReply({ embeds: [embed] });
    }
});

// ─── 신규 멤버 자동 배신자 등록 ───────────────────────────────
client.on(Events.GuildMemberAdd, async member => {
    if (member.user.bot) return;
    if (immuneUsers.has(member.user.id)) return;

    const now = Date.now();
    betrayRecords.set(member.user.id, now);
    saveBetrayals();

    console.log(`🆕 ${member.user.tag} 님이 서버에 가입 → 즉시 배신자로 등록됨`);

    // 알림 채널이 설정되어 있으면 알림 전송
    const targetChannelId = settings[member.guild.id];
    if (targetChannelId) {
        try {
            const channel = await client.channels.fetch(targetChannelId);
            if (channel) {
                const embed = {
                    color: 0x8B0000,
                    title: '🆕 신규 배신자 자동 등록 🆕',
                    description: `**${member.displayName}** 님이 서버에 가입했습니다!\n통화방에 들어오지 않은 채로 시간이 흐르면 자동으로 배신 시간이 누적됩니다.`,
                    thumbnail: {
                        url: member.user.displayAvatarURL({ dynamic: true })
                    },
                    timestamp: new Date()
                };
                channel.send({ content: `🆕 **신규 멤버 배신자 자동 등록:** ${member.displayName}`, embeds: [embed] });
            }
        } catch (error) {
            console.error('신규 멤버 배신 알림 전송 중 오류:', error);
        }
    }
});

client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
    // 봇인 경우 무시
    if (oldState.member.user.bot) return;

    const userId = oldState.id;
    const guildId = oldState.guild.id;

    // 면제권 보유자인 경우 무시
    if (immuneUsers.has(userId)) return;

    // 1. 누군가 통화방을 나갔을 때 (배신 시작)
    if (oldState.channelId && !newState.channelId) {
        // 배신 횟수 증가
        const currentCount = betrayCounts.get(userId) || 0;
        betrayCounts.set(userId, currentCount + 1);
        saveBetrayCounts();

        betrayRecords.set(userId, Date.now());
        saveBetrayals(); // 컴퓨터나 봇이 꺼져도 파일로 남도록 저장!
        console.log(`${oldState.member.user.tag} 님이 통화방을 퇴장. (배신 시작)`);

        // 퇴장(도주) 알림 전송
        const targetChannelId = settings[guildId];
        if (targetChannelId) {
            try {
                const channel = await client.channels.fetch(targetChannelId);
                if (channel) {
                    const displayName = oldState.member.displayName;
                    const embed = {
                        color: 0x000000, // 검은색으로 강력하게 표현
                        title: '🏃 배신자 도주 발생 🏃',
                        description: `**${displayName} 님이 매정하게 통화방을 이탈했습니다!**\n이 배신행위는 똑똑히 기록되며, 다시 돌아올 때까지의 시간을 측정합니다.`,
                        thumbnail: {
                            url: oldState.member.user.displayAvatarURL({ dynamic: true })
                        },
                        timestamp: new Date()
                    };
                    channel.send({ content: `🚨 **배신자 발생!** ${displayName} 🚨`, embeds: [embed] });
                }
            } catch (error) {
                console.error('퇴장 메시 전송 중 오류 발생:', error);
            }
        }
    }
    
    // 2. 누군가 통화방에 들어왔을 때 (배신 끝, 복귀)
    else if (!oldState.channelId && newState.channelId) {
        if (betrayRecords.has(userId)) {
            const leaveTime = betrayRecords.get(userId);
            const returnTime = Date.now();
            const duration = returnTime - leaveTime;

            // 누적 미접속 시간 합산
            const prevTotal = betrayTotalMs.get(userId) || 0;
            betrayTotalMs.set(userId, prevTotal + duration);
            saveBetrayTotalMs();
            
            // 기록 삭제 (재사용을 위해)
            betrayRecords.delete(userId);
            saveBetrayals(); // 복귀했으니 파일에서도 지움

            // 알림 보낼 채널이 설정되어 있는지 확인
            const targetChannelId = settings[guildId];
            if (targetChannelId) {
                try {
                    const channel = await client.channels.fetch(targetChannelId);
                    if (channel) {
                        const displayName = oldState.member.displayName;
                        const embed = {
                            color: 0xff0000,
                            title: '🚨 배신자 검거 완료 🚨',
                            description: `**${displayName}** 님이 기어코 통화방으로 돌아왔습니다!`,
                            fields: [
                                {
                                    name: '배신한 시간 (자리 비운 시간)',
                                    value: `**${formatDuration(duration)}**`,
                                    inline: false
                                },
                                {
                                    name: '나간 시간',
                                    value: `<t:${Math.floor(leaveTime / 1000)}:T>`,
                                    inline: true
                                },
                                {
                                    name: '돌아온 시간',
                                    value: `<t:${Math.floor(returnTime / 1000)}:T>`,
                                    inline: true
                                }
                            ],
                            thumbnail: {
                                url: oldState.member.user.displayAvatarURL({ dynamic: true })
                            },
                            timestamp: new Date()
                        };
                        channel.send({ embeds: [embed] });
                    }
                } catch (error) {
                    console.error('메시지 전송 중 오류 발생:', error);
                }
            } else {
                console.log(`[${newState.guild.name}] 사용자가 돌아왔지만 배신 알림 채팅방이 설정되지 않았습니다. '!배신채널'을 입력해주세요.`);
            }
        }
    }
    
    // 3. 통화방 내에서 상태 변경 (헤드셋/마이크 끄기 등 얌체 짓 감지)
    else if (oldState.channelId && newState.channelId) {
        let isMuted = false;
        let color = 0x000000;
        let title = '';
        let description = '';
        const displayName = oldState.member.displayName;

        // 헤드셋(소리) 끄기 감지 (보통 헤드셋을 끄면 마이크도 꺼짐)
        if (!oldState.selfDeaf && newState.selfDeaf) {
            isMuted = true;
            color = 0xFF4500; // 주황-빨강 계열
            title = '🙉 심각한 얌체 감지 (헤드셋 끔) 🙉';
            description = `**${displayName} 님이 통화방에 있으면서 [헤드셋(소리)]마저 꺼버렸습니다!!!**\n아예 듣지도 않겠다는 최악의 기만행위이며 자리를 비웠을 확률이 매우 높습니다.`;
        }
        // 마이크 끄기 감지
        else if (!oldState.selfMute && newState.selfMute) {
            isMuted = true;
            color = 0xFFA500; // 주황색
            title = '🤫 얌체 배신 감지 (마이크 끔) 🤫';
            description = `**${displayName} 님이 통화방 안에서 교묘하게 [마이크]를 껐습니다!!!**\n듣기만 하겠다는 비열한 심보가 감지되었습니다.`;
        }

        if (isMuted) {
            const targetChannelId = settings[guildId];
            if (targetChannelId) {
                try {
                    const channel = await client.channels.fetch(targetChannelId);
                    if (channel) {
                        const embed = {
                            color: color,
                            title: title,
                            description: description,
                            thumbnail: {
                                url: oldState.member.user.displayAvatarURL({ dynamic: true })
                            },
                            timestamp: new Date()
                        };
                        channel.send({ content: `⚠️ **꼼수 감지!** ${displayName} ⚠️`, embeds: [embed] });
                    }
                } catch (error) {
                    console.error('상태 변경 알림 메시지 전송 중 오류 발생:', error);
                }
            }
        }
    }
});

// --- 오토 무음 감지 시스템용 트리거 함수 ---
async function triggerAutoInspection(targetMember, textChannelId) {
    if (!textChannelId) return;
    
    try {
        const channel = await client.channels.fetch(textChannelId);
        if (!channel) return;

        const embed = {
            color: 0xFF0000,
            title: '💣 오토 무음 감지: 하드웨어 꼼수 경보 💣',
            description: `**[오토 무음 감지 시스템]** 5분 동안 단 한 마디도 하지 않았습니다!\n\n**1분 안에 아래 [생존 확인] 버튼을 누르지 않으면, 통화방에서 강제 추방(강퇴)되며 즉시 배신신 스택 1회가 쌓입니다!** 😈`,
            thumbnail: { url: targetMember.user.displayAvatarURL({ dynamic: true }) },
            timestamp: new Date()
        };

        const confirmBtn = new ButtonBuilder()
            .setCustomId('auto_survive')
            .setLabel('🙋‍♂️ 살려주세요! (눈팅족 생존 신고)')
            .setStyle(ButtonStyle.Danger);

        const row = new ActionRowBuilder().addComponents(confirmBtn);

        const inspectionMsg = await channel.send({
            content: `🚨 **자동 검문 발령:** **${targetMember.displayName}** 봇이 당신의 무음을 감지했습니다!`,
            embeds: [embed],
            components: [row]
        });

        const collector = inspectionMsg.createMessageComponentCollector({
            componentType: ComponentType.Button,
            time: 60000 
        });

        collector.on('collect', async i => {
            if (i.customId === 'auto_survive') {
                if (i.user.id !== targetMember.user.id) {
                    await i.reply({ content: `👮‍♂️ 대리 출석은 불가합니다! **${targetMember.displayName}** 님이 직접 눌러야 합니다.`, ephemeral: true });
                    return;
                }
                await i.update({
                    content: `✅ **${targetMember.displayName}** 님은 양심적으로 딴짓을 하지 않는 눈팅족/귀팅족으로 확인되었습니다. (5분 유예)`,
                    embeds: [],
                    components: []
                });
                collector.stop('survived');
                lastSpoke.set(targetMember.user.id, Date.now()); // 생존 시 5분 시간 리셋
            }
        });

        collector.on('end', async (collected, reason) => {
            if (reason !== 'survived') {
                await inspectionMsg.edit({
                    content: `💥 **자동 검문 실패!** **${targetMember.displayName}** 님이 1분 내에 응답하지 않아 추방 응징을 시작합니다.`,
                    embeds: [],
                    components: []
                }).catch(console.error);

                if (targetMember.voice.channelId) {
                    targetMember.voice.disconnect("오토 무음 감지: 감시 실패")
                        .then(() => {
                            // 강제퇴장 당하면 voiceStateUpdate 이벤트 트리거 됨!
                        })
                        .catch(err => {
                            console.error(err);
                            channel.send("❌ 강제 퇴장 권한이 없습니다!");
                        });
                }
            }
        });
    } catch (e) {
        console.error("자동 검문 에러", e);
    }
}

client.login(process.env.DISCORD_TOKEN);
