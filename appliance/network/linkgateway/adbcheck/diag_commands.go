package adbcheck

import (
	"context"
	"strconv"
	"strings"
)

// Horizontal whitespace classes for POSIX/toybox sed (4 bytes vs 12 for [[:space:]]).
const (
	ws     = "[ \t]"
	nws    = "[^ \t]"
	capSep = "[& \t]"
	capEnd = "([]& \t]|$)"
)

// All diagnostic commands run read-only filters on Android (uid 2000).
// Every sed replacement anchors the full line (^...$) so raw dumpsys text,
// phone numbers, SSIDs, BSSIDs, IPs, hostnames, serials, stack traces, and
// Gateway's private application ID never leave the phone.
// Block braces in sed use newlines rather than semicolons for toybox sed compatibility.
// Each command stays well below maxPayload (4096 bytes) on both OPEN and stdout.
const (
	diagGatewayCmd command = "exec 2>/dev/null; " +
		`pkg=$(cmd package list packages --user 0 .link.gateway | sed -nE 's/^package:([a-z][a-z0-9_.]*\.link\.gateway)$/\1/p'); ` +
		`if [ -z "$pkg" ]; then echo gw.pkg=missing; else ` +
		`d=$(printf '%s' "$pkg" | sha256sum); ` +
		`if [ "${d%% *}" = ` + appDigest + ` ]; then echo gw.pkg=ok; else pkg=""; echo gw.pkg=mismatch; fi; fi; ` +
		`if [ -n "$pkg" ]; then ` +
		`dumpsys -t 2 package "$pkg" | sed -nE '` +
		`/^` + ws + `*Hidden system packages:/q` + "\n" +
		`/^` + ws + `*versionCode=[0-9]+/{` + "\n" +
		`h; s/^` + ws + `*versionCode=([0-9]+).*$/gw.vc=\1/p; g; s/^.*targetSdk=([0-9]+).*$/gw.sdk=\1/p` + "\n" +
		`}` + "\n" +
		`s/^` + ws + `*targetSdk=([0-9]+).*$/gw.sdk=\1/p` + "\n" +
		`/^` + ws + `*User 0: /,/^` + ws + `*(User [1-9]|Queries:|Dexopt state:|Compiler stats:|Hidden system packages:)/{` + "\n" +
		`/^` + ws + `*User 0: /{` + "\n" +
		`h; s/^.*installed=(true|false).*$/gw.inst=\1/p; g; s/^.*stopped=(true|false).*$/gw.stop=\1/p; g; s/^.*suspended=(true|false).*$/gw.susp=\1/p; g; s/^.*hidden=(true|false).*$/gw.hid=\1/p; g; s/^.*enabled=([0-4]).*$/gw.en=\1/p` + "\n" +
		`}` + "\n" +
		`s/^` + ws + `*runtime permissions:` + ws + `*$/gw.rperm=1/p` + "\n" +
		`s/^` + ws + `*android\.permission\.(READ_PHONE_STATE|READ_PHONE_NUMBERS|CALL_PHONE|ANSWER_PHONE_CALLS|READ_CALL_LOG|SEND_SMS|RECEIVE_SMS|READ_SMS|RECEIVE_MMS|RECORD_AUDIO|POST_NOTIFICATIONS|READ_CONTACTS|ACCESS_FINE_LOCATION|ACCESS_COARSE_LOCATION|BLUETOOTH_CONNECT): granted=(true|false).*$/gw.p=\1:\2/p` + "\n" +
		`s/^` + ws + `*android\.permission\.[A-Z0-9_]+: granted=(true|false).*$/gw.po=\1/p` + "\n" +
		`}' | head -n 80; ` +
		`wl=$(dumpsys -t 1 deviceidle whitelist); case "$wl" in *",$pkg,"*) echo gw.doze=true;; *system,*|*user,*) echo gw.doze=false;; esac; ` +
		`am get-standby-bucket "$pkg" | sed -nE 's/^([0-9]{1,2})` + ws + `*$/gw.bkt=\1/p' | head -n 1; ` +
		`cmd appops get "$pkg" | sed -nE 's/^` + ws + `*(Uid mode:` + ws + `*)?(RUN_ANY_IN_BACKGROUND|AUTO_REVOKE_PERMISSIONS_IF_UNUSED|SCHEDULE_EXACT_ALARM):` + ws + `*(allow|ignore|deny|default|foreground).*$/gw.op=\2:\3/p' | head -n 12; ` +
		`cmd app_hibernation get-state "$pkg" | sed -nE 's/^(true|false)` + ws + `*$/gw.hib=\1/p' | head -n 1; ` +
		`dumpsys -t 1 activity services "$pkg" | sed -nE '` +
		`s/^ACTIVITY MANAGER SERVICES \(dumpsys activity services\)$/gw.svc=hdr/p` + "\n" +
		`s/^  \(nothing\)$/gw.svc=empty/p` + "\n" +
		`s/^  \* ServiceRecord\{[[:xdigit:]]+ u0 .*$/gw.svc=rec/p` + "\n" +
		`s/^` + ws + `+isForeground=(true|false).*$/gw.svc=fg:\1/p` + "\n" +
		`s/^` + ws + `+app=ProcessRecord\{.*$/gw.svc=proc/p` + "\n" +
		`s/^` + ws + `+app=null(` + ws + `|$).*$/gw.svc=null/p` + "\n" +
		`/crashCount=[0-9]+/{` + "\n" +
		`h; s/^.*crashCount=([0-9]+).*$/gw.svc=cc:\1/p; g` + "\n" +
		`}` + "\n" +
		`/restartCount=[0-9]+/s/^.*restartCount=([0-9]+).*$/gw.svc=rc:\1/p` + "\n" +
		`s/^` + ws + `*Restarting services:` + ws + `*$/gw.svc=restarting/p' | head -n 64; ` +
		`dumpsys -t 1 activity exit-info "$pkg" | sed -nE '` +
		`s/^ACTIVITY MANAGER .*$/gw.exit=hdr/p` + "\n" +
		`s/^` + ws + `*Historical Process Exit.*$/gw.exit=hdr/p` + "\n" +
		`s/^.*reason=([0-9]{1,2})` + ws + `*\([A-Z0-9_]+\).*$/gw.exit=\1/p` + "\n" +
		`s/^` + ws + `*Reason:` + ws + `*REASON_[A-Z0-9_]+` + ws + `*\(([0-9]{1,2})\).*$/gw.exit=\1/p' | head -n 32; ` +
		`fi; ` +
		`settings get global low_power | sed -nE 's/^([01])$/gw.psave=\1/p' | head -n 1; ` +
		`cmd netpolicy get restrict-background | sed -nE 's/^Restrict background status: (enabled|disabled)` + ws + `*$/gw.dsave=\1/p' | head -n 1; true`

	diagBootCmd command = "exec 2>/dev/null; " +
		`sed -nE 's/^([0-9]+)\.[0-9]+ .*$/bt.up=\1/p' /proc/uptime | head -n 1; ` +
		`getprop sys.boot_completed | sed -nE 's/^([01])$/bt.done=\1/p' | head -n 1; ` +
		`getprop sys.user.0.ce_available | sed -nE 's/^(true|false)$/bt.ce=\1/p' | head -n 1; ` +
		`settings get global boot_count | sed -nE 's/^([0-9]{1,9})$/bt.cnt=\1/p' | head -n 1; ` +
		`br=$(getprop sys.boot.reason.last); [ -n "$br" ] || br=$(getprop sys.boot.reason); [ -n "$br" ] || br=$(getprop ro.boot.bootreason); ` +
		`case "$br" in "") ;; *ota*|*unattended*|*resume_on_reboot*|*update*) echo bt.rsn=update;; *thermal*) echo bt.rsn=thermal;; ` +
		`*watchdog*|*wdog*|*panic*|*hard_reset*|*ocp*|*crash*) echo bt.rsn=crash_or_watchdog;; *recovery*) echo bt.rsn=recovery;; ` +
		`*userrequested*|reboot) echo bt.rsn=user_requested;; *lowbattery*|*battery*|*power*) echo bt.rsn=power;; ` +
		`*cold*|*pwrkey*|*usb*) echo bt.rsn=cold_boot;; *) echo bt.rsn=other;; esac; ` +
		`dumpsys -t 1 user | sed -nE '/UserInfo\{0:/,/UserInfo\{[1-9]/{` + "\n" +
		`s/^` + ws + `*State:` + ws + `*(RUNNING_UNLOCKED|RUNNING_LOCKED|RUNNING_UNLOCKING|BOOTING|STOPPING|SHUTDOWN).*$/bt.ust=\1/p` + "\n" +
		`}' | head -n 1; ` +
		`dumpsys -t 1 window policy | sed -nE '` +
		`s/^` + ws + `*mShowingLockscreen=(true|false).*$/bt.kg=\1/p` + "\n" +
		`s/^` + ws + `*isStatusBarKeyguard=(true|false).*$/bt.kg2=\1/p` + "\n" +
		`/KeyguardServiceDelegate/,/dreaming=/{` + "\n" +
		`s/^` + ws + `*showing=(true|false).*$/bt.kg3=\1/p` + "\n" +
		`}' | head -n 3; ` +
		`getprop ro.boot.slot_suffix | sed -nE 's/^_([ab])$/up.slot=\1/p' | head -n 1; ` +
		`getprop ro.build.version.release | sed -nE 's/^([0-9]{1,2}(\.[0-9]{1,2}){0,2})$/up.rel=\1/p' | head -n 1; ` +
		`getprop ro.build.version.sdk | sed -nE 's/^([0-9]{1,2})$/up.sdk=\1/p' | head -n 1; ` +
		`getprop ro.build.version.security_patch | sed -nE 's/^([0-9]{4}-[0-9]{2}-[0-9]{2})$/up.pat=\1/p' | head -n 1; ` +
		`settings get global ota_disable_automatic_update | sed -nE 's/^([01])$/up.noauto=\1/p' | head -n 1; ` +
		`ue='(UPDATE_STATUS_)?(IDLE|CHECKING_FOR_UPDATE|UPDATE_AVAILABLE|DOWNLOADING|VERIFYING|FINALIZING|UPDATED_NEED_REBOOT|REPORTING_ERROR_EVENT|ATTEMPTING_ROLLBACK|DISABLED|NEED_PERMISSION_TO_UPDATE)'; ` +
		`dumpsys -t 1 update_engine | sed -nE '` +
		`/CURRENT_OP=/{` + "\n" +
		`h; s/^.*CURRENT_OP=('"$ue"').*$/up.eng=\1/p; g` + "\n" +
		`}` + "\n" +
		`/^` + ws + `*status[=:]/{` + "\n" +
		`h; s/^` + ws + `*status[=:]` + ws + `*(10|[0-9]|'"$ue"').*$/up.eng=\1/p; g` + "\n" +
		`}` + "\n" +
		`/PROGRESS=/s/^.*PROGRESS=([01](\.[0-9]+)?).*$/up.prog=\1/p' | head -n 4; ` +
		`dumpsys -t 1 system_update | sed -nE '` +
		`/status=[0-5]/{` + "\n" +
		`h; s/^.*status=([0-5]).*$/up.sys=\1/p; g` + "\n" +
		`}` + "\n" +
		`/is_security_update=(true|false)/s/^.*is_security_update=(true|false).*$/up.sec=\1/p' | head -n 4; true`

	diagResourcesCmd command = "exec 2>/dev/null; " +
		`nproc | sed -nE 's/^([0-9]{1,2})$/cpu.n=\1/p' | head -n 1; ` +
		`sed -nE 's/^([0-9]+\.[0-9]{2}) ([0-9]+\.[0-9]{2}) ([0-9]+\.[0-9]{2}) .*$/cpu.ld=\1,\2,\3/p' /proc/loadavg | head -n 1; ` +
		`dumpsys -t 1 cpuinfo | sed -nE 's/^([0-9]{1,3})(\.[0-9]+)?% TOTAL:.*$/cpu.pct=\1/p' | head -n 1; ` +
		`sed -nE 's/^(MemTotal|MemAvailable|SwapTotal|SwapFree):` + ws + `*([0-9]+) kB` + ws + `*$/mem.\1=\2/p' /proc/meminfo | head -n 8; ` +
		`df -k /data | sed -nE 's/^(` + nws + `+` + ws + `+|` + ws + `*)([0-9]+)` + ws + `+[0-9]+` + ws + `+([0-9]+)` + ws + `+([0-9]{1,3})%` + ws + `+\/data` + ws + `*$/st.df=\2,\3,\4/p' | head -n 1; ` +
		`dumpsys -t 1 devicestoragemonitor | sed -nE 's/^.*mIsLow=(true|false).*$/st.low=\1/p; s/^.*level=(NORMAL|LOW|FULL).*$/st.lvl=\1/p' | head -n 2; ` +
		`dumpsys -t 1 battery | sed -nE '` +
		`s/^` + ws + `*AC powered:` + ws + `*(true|false)` + ws + `*$/bat.ac=\1/p` + "\n" +
		`s/^` + ws + `*USB powered:` + ws + `*(true|false)` + ws + `*$/bat.usb=\1/p` + "\n" +
		`s/^` + ws + `*Wireless powered:` + ws + `*(true|false)` + ws + `*$/bat.wl=\1/p` + "\n" +
		`s/^` + ws + `*Dock powered:` + ws + `*(true|false)` + ws + `*$/bat.dk=\1/p` + "\n" +
		`s/^` + ws + `*status:` + ws + `*([0-9]+)` + ws + `*$/bat.st=\1/p` + "\n" +
		`s/^` + ws + `*health:` + ws + `*([0-9]+)` + ws + `*$/bat.hl=\1/p` + "\n" +
		`s/^` + ws + `*present:` + ws + `*(true|false)` + ws + `*$/bat.pr=\1/p` + "\n" +
		`s/^` + ws + `*level:` + ws + `*([0-9]+)` + ws + `*$/bat.lv=\1/p` + "\n" +
		`s/^` + ws + `*scale:` + ws + `*([0-9]+)` + ws + `*$/bat.sc=\1/p` + "\n" +
		`s/^` + ws + `*voltage:` + ws + `*([0-9]+)` + ws + `*$/bat.mv=\1/p` + "\n" +
		`s/^` + ws + `*temperature:` + ws + `*(-?[0-9]+)` + ws + `*$/bat.tc=\1/p` + "\n" +
		`s/^` + ws + `*Charge counter:` + ws + `*([0-9]+)` + ws + `*$/bat.cc=\1/p` + "\n" +
		`s/^` + ws + `*(Battery )?[Cc]ycle count:` + ws + `*([0-9]+)` + ws + `*$/bat.cy=\2/p' | head -n 20; ` +
		`cf=$(cat /sys/class/power_supply/battery/charge_full); cd=$(cat /sys/class/power_supply/battery/charge_full_design); ` +
		`printf '%s,%s\n' "$cf" "$cd" | sed -nE 's/^([0-9]{1,10}),([0-9]{1,10})$/bat.cap=\1,\2/p'; true`

	diagNetConnCmd command = "exec 2>/dev/null; " +
		`dumpsys -t 1 wifi | sed -nE '` +
		`s/^Wi-Fi is (enabled|disabled).*$/wf.en=\1/p` + "\n" +
		`/(mWifiInfo|WifiInfo)[ :]/ {` + "\n" +
		`h; ` +
		`s/^.*Supplicant state:` + ws + `*(COMPLETED|ASSOCIATING|ASSOCIATED|FOUR_WAY_HANDSHAKE|GROUP_HANDSHAKE|AUTHENTICATING|SCANNING|DISCONNECTED|INACTIVE|DORMANT|INTERFACE_DISABLED|UNINITIALIZED|INVALID).*$/wf.st=\1/p; g; ` +
		`s/^.*RSSI:` + ws + `*(-?[0-9]+).*$/wf.rssi=\1/p; g; ` +
		`s/^.*Link speed:` + ws + `*([0-9]+).*$/wf.spd=\1/p; g; ` +
		`s/^.*Frequency:` + ws + `*([0-9]+).*$/wf.freq=\1/p` + "\n" +
		`}' | head -n 10; ` +
		`settings get global private_dns_mode | sed -nE 's/^(off|opportunistic|hostname|null)$/dns.mode=\1/p' | head -n 1; ` +
		`tr='WIFI|CELLULAR|ETHERNET|VPN|BLUETOOTH|USB|LOWPAN|WIFI_AWARE|SATELLITE'; ` +
		`conn=$(dumpsys -t 1 connectivity | sed -nE '/^(Network Requests:|Event log:|Local logs:|Connectivity diagnostics:)/q; /^` + ws + `*(Active default network:|NetworkAgentInfo|NetworkCapabilities|LinkProperties|lp\{|nc\{|\[ Transports:)/p'); ` +
		`netid=$(printf '%s\n' "$conn" | sed -nE 's/^` + ws + `*Active default network:` + ws + `*([0-9]+|none).*$/\1/p' | head -n 1); ` +
		`if [ "$netid" = none ]; then echo net.tr=none; elif [ -n "$netid" ]; then ` +
		`printf '%s\n' "$conn" | sed -nE '/network\{'"$netid"'\}/,/NetworkAgentInfo/{` + "\n" +
		`/network\{'"$netid"'\}/!{` + "\n" +
		`/NetworkAgentInfo/q` + "\n" +
		`}` + "\n" +
		`h; ` +
		`s/^.*Transports:` + ws + `*(('"$tr"')(\|('"$tr"'))*).*$/net.tr=\1/p; g; ` +
		`/Capabilities:/s/^.*$/net.caps=1/p; g; ` +
		`/Capabilities:.*` + capSep + `VALIDATED` + capEnd + `/s/^.*$/net.val=1/p; g; ` +
		`/Capabilities:.*` + capSep + `CAPTIVE_PORTAL` + capEnd + `/s/^.*$/net.cap=1/p; g; ` +
		`/Capabilities:.*` + capSep + `NOT_METERED` + capEnd + `/s/^.*$/net.nmet=1/p; g; ` +
		`/Capabilities:.*` + capSep + `NOT_VPN` + capEnd + `/s/^.*$/net.nvpn=1/p; g; ` +
		`/Capabilities:.*` + capSep + `INTERNET` + capEnd + `/s/^.*$/net.inet=1/p; g; ` +
		`/DnsAddresses:` + ws + `*\[` + ws + `*\]/s/^.*$/dns.srv=0/p; g; ` +
		`/DnsAddresses:` + ws + `*\[[^]]*[0-9a-fA-F][^]]*\]/s/^.*$/dns.srv=1/p; g; ` +
		`/PrivateDnsBroken/s/^.*$/dns.brk=1/p` + "\n" +
		`}' | head -n 20; ` +
		`dumpsys -t 1 dnsresolver | sed -nE '/^` + ws + `*NetId:` + ws + `*'"$netid"'([^0-9]|$)/,/^` + ws + `*NetId:/{` + "\n" +
		`/^` + ws + `*NetId:` + ws + `*'"$netid"'([^0-9]|$)/!{` + "\n" +
		`/^` + ws + `*NetId:/q` + "\n" +
		`}` + "\n" +
		`/status\{success\}/s/^.*$/dns.pdok=true/p` + "\n" +
		`/status\{fail\}/s/^.*$/dns.pdok=false/p` + "\n" +
		`}' | head -n 4; fi; true`

	diagRadioUSBCmd command = "exec 2>/dev/null; " +
		`settings get global airplane_mode_on | sed -nE 's/^([01])$/mob.air=\1/p' | head -n 1; ` +
		`settings get global mobile_data | sed -nE 's/^([01])$/mob.dat=\1/p' | head -n 1; ` +
		`sim='READY|LOADED|ABSENT|NOT_READY|PIN_REQUIRED|PUK_REQUIRED|NETWORK_LOCKED|CARD_IO_ERROR|CARD_RESTRICTED|PERM_DISABLED|UNKNOWN'; ` +
		`getprop gsm.sim.state | sed -nE 's/^(('"$sim"')(,('"$sim"'))?)$/mob.sim=\1/p' | head -n 1; ` +
		`rat='NR_NSA|NR_SA|NR|LTE_CA|LTE|IWLAN|HSPAP|HSPA|HSDPA|HSUPA|UMTS|TD_SCDMA|EDGE|GPRS|GSM|UNKNOWN'; ` +
		`dumpsys -t 1 telephony.registry | sed -E '/mSignalStrength=/s/,/\nmSignalStrength=/g' | sed -nE '` +
		`/mServiceState=/{` + "\n" +
		`h; s/^.*mVoiceRegState=([0-3]).*$/mob.vreg=\1/p; g; s/^.*mDataRegState=([0-3]).*$/mob.dreg=\1/p; g; ` +
		`s/^.*roaming=(true|false).*$/mob.roam=\1/p; g; s/^.*mVoiceRoamingType=([0-3]).*$/mob.vroam=\1/p; g; s/^.*mDataRoamingType=([0-3]).*$/mob.droam=\1/p; g; ` +
		`s/^.*accessNetworkTechnology=('"$rat"').*$/mob.rat=\1/p; g; ` +
		`s/^.*getRilDataRadioTechnology=[0-9]+\(('"$rat"')\).*$/mob.rat2=\1/p; g; ` +
		`/(mNrState|nrState)=CONNECTED/s/^.*$/mob.nrnsa=1/p` + "\n" +
		`}` + "\n" +
		`s/^` + ws + `*mDataConnectionState=([0-4])([^0-9]|$).*$/mob.dcon=\1/p` + "\n" +
		`/mSignalStrength=/s/^.*level` + ws + `*=` + ws + `*([0-4])([^0-9]|$).*$/mob.sig=\1/p' | head -n 28; ` +
		`us=$(getprop sys.usb.state); [ -n "$us" ] || us=$(getprop sys.usb.config); ` +
		`case ",$us," in *,adb,*) echo usb.adb=true;; *[a-z]*,) echo usb.adb=false;; esac; ` +
		`case ",$us," in *,ncm,*) echo usb.tmode=ncm;; *,rndis,*) echo usb.tmode=rndis;; *[a-z]*,) echo usb.tmode=none;; esac; ` +
		`dumpsys -t 1 usb | sed -nE '` +
		`s/^` + ws + `*mConnected[=:]` + ws + `*(true|false).*$/usb.conn=\1/p` + "\n" +
		`s/^` + ws + `*mConfigured[=:]` + ws + `*(true|false).*$/usb.conf=\1/p` + "\n" +
		`/data_role=/{` + "\n" +
		`h; s/^.*data_role=(device|host|none).*$/usb.dr=\1/p; g` + "\n" +
		`}` + "\n" +
		`/power_role=/{` + "\n" +
		`h; s/^.*power_role=(sink|source|none).*$/usb.pr=\1/p; g` + "\n" +
		`}` + "\n" +
		`/connected=(true|false)/{` + "\n" +
		`h; s/^.*connected=(true|false).*$/usb.pconn=\1/p; g` + "\n" +
		`}` + "\n" +
		`/contaminant/s/^.*contaminant[^=]*=(DETECTED|NOT_DETECTED|DISABLED|NOT_SUPPORTED).*$/usb.cont=\1/p' | head -n 12; ` +
		`dumpsys -t 1 tethering | sed -nE '` +
		`s/^.*(ncm|rndis|usb)[0-9].*(Tethered|TETHERED|state=tethered).*$/usb.tact=true/p` + "\n" +
		`s/^` + ws + `*Tethered:` + ws + `*\[.*(ncm|rndis|usb)[0-9].*\].*$/usb.tact=true/p` + "\n" +
		`s/^` + ws + `*Tethered:` + ws + `*\[\].*$/usb.tact=false/p' | head -n 3; true`

	diagHardwareCmd command = "exec 2>/dev/null; " +
		`dumpsys -t 1 thermalservice | sed -nE '` +
		`s/^` + ws + `*Current Status:` + ws + `*([0-6]).*$/hw.thst=\1/p` + "\n" +
		`/^Current temperatures from HAL:/,/^(Current cooling|HAL Ready|Cached|Thermal|` + ws + `*$)/s/^` + ws + `*Temperature\{mValue=(-?[0-9]+(\.[0-9]+)?),` + ws + `*mType=([0-5]),.*$/hw.th=\3:\1/p' | head -n 48; ` +
		`bb=$(getprop gsm.version.baseband); if [ -n "$bb" ]; then echo hw.modem=true; elif [ -n "$(getprop ro.build.version.sdk)" ]; then echo hw.modem=false; fi; ` +
		`sim='READY|LOADED|ABSENT|NOT_READY|PIN_REQUIRED|PUK_REQUIRED|NETWORK_LOCKED|CARD_IO_ERROR|CARD_RESTRICTED|PERM_DISABLED|UNKNOWN'; ` +
		`getprop gsm.sim.state | sed -nE 's/^(('"$sim"')(,('"$sim"'))?)$/hw.sim=\1/p' | head -n 1; ` +
		`dumpsys -t 1 audio | sed -nE '` +
		`s/^` + ws + `*In mode:` + ws + `*(MODE_NORMAL|MODE_RINGTONE|MODE_IN_CALL|MODE_IN_COMMUNICATION|MODE_CALL_SCREENING).*$/hw.amode=\1/p` + "\n" +
		`s/^` + ws + `*Microphone mute:` + ws + `*(true|false).*$/hw.micm=\1/p` + "\n" +
		`s/^` + ws + `*mMicMuteFrom(Switch|Restrictions|Api)=(true|false).*$/hw.micm2=\2/p' | head -n 8; ` +
		`case "$(service check media.audio_flinger)" in *": found") echo hw.ahal=true;; *": not found") echo hw.ahal=false;; esac; ` +
		`dumpsys -t 1 power | sed -nE 's/^` + ws + `*mWakefulness=(Awake|Asleep|Dozing|Dreaming).*$/hw.wake=\1/p; s/^` + ws + `*mStayOn=(true|false).*$/hw.stay=\1/p' | head -n 4; ` +
		`dumpsys -t 1 sensorservice | sed -nE 's/^` + ws + `*Total ([0-9]{1,3}) h\/w sensors.*$/hw.sens=\1/p' | head -n 1; ` +
		`getprop ro.boot.verifiedbootstate | sed -nE 's/^(green|yellow|orange|red)$/hw.vb=\1/p' | head -n 1; ` +
		`getprop ro.boot.flash.locked | sed -nE 's/^([01])$/hw.bl=\1/p' | head -n 1; ` +
		`getprop ro.boot.vbmeta.device_state | sed -nE 's/^(locked|unlocked)$/hw.bl2=\1/p' | head -n 1; ` +
		`for f in /sys/devices/platform/*/health_descriptor/life_time_estimation_a /sys/bus/scsi/devices/*/health_descriptor/life_time_estimation_a; do ` +
		`if [ -r "$f" ]; then sed -nE 's/^(0x0[1-9aAbB])$/hw.ufs=\1/p' "$f" | head -n 1; break; fi; done; ` +
		`for s in phone isms telecom audio connectivity wifi usb; do ` +
		`case "$(service check "$s")" in *": found") echo "sys.svc=$s:ok";; *": not found") echo "sys.svc=$s:fail";; esac; done; ` +
		`dumpsys -t 1 dropbox | tail -n 200 | sed -nE '` +
		`s/^Drop box contents: [0-9]+ entries$/hdr/p` + "\n" +
		`s/^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2} (system_server_crash|system_server_native_crash|system_server_anr|system_server_watchdog|SYSTEM_TOMBSTONE|SYSTEM_LAST_KMSG|APANIC_CONSOLE|data_app_crash|data_app_native_crash|system_app_crash|data_app_anr|system_app_anr) .*$/\1/p` + "\n" +
		`s/^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2} [A-Za-z0-9_]+ \(.*$/seen/p' | ` +
		`{ sc=0; sa=0; wd=0; ts=0; kp=0; ac=0; aa=0; ok=0; while IFS= read -r t; do ok=1; case "$t" in ` +
		`system_server_crash|system_server_native_crash) sc=$((sc+1));; ` +
		`system_server_anr) sa=$((sa+1));; ` +
		`system_server_watchdog) wd=$((wd+1));; ` +
		`SYSTEM_TOMBSTONE) ts=$((ts+1));; ` +
		`SYSTEM_LAST_KMSG|APANIC_CONSOLE) kp=$((kp+1));; ` +
		`data_app_crash|data_app_native_crash|system_app_crash) ac=$((ac+1));; ` +
		`data_app_anr|system_app_anr) aa=$((aa+1));; ` +
		`esac; done; [ "$ok" = 1 ] && echo "db=$sc,$sa,$wd,$ts,$kp,$ac,$aa"; }; true`
)

// collectDiagnostics runs the six grouped read-only probes within ctx.
// Any transport failure or timeout stops immediately while preserving all
// previously parsed groups and core Result readings.
func (c *client) collectDiagnostics(ctx context.Context, r Result, installed *bool) *Diagnostics {
	d := &Diagnostics{Complete: true}
	var netConnOut, radioUSBOut string
	var hasNetOut bool
	var failedSys []string
	var androidErrors *AndroidErrorsDiag

	runGroup := func(cmd command, parse func(string)) bool {
		if ctx.Err() != nil {
			d.Complete = false
			return false
		}
		out, st := c.exec(cmd)
		switch st {
		case execOK:
			parse(out)
			return true
		case execFailed:
			d.Complete = false
			return true
		default:
			d.Complete = false
			return false
		}
	}

	alive := runGroup(diagGatewayCmd, func(out string) {
		d.Gateway = parseGatewayDiag(out, r.Running, installed)
	})
	if alive {
		alive = runGroup(diagBootCmd, func(out string) {
			d.Boot, d.Update = parseBootUpdateDiag(out)
		})
	}
	if alive {
		alive = runGroup(diagResourcesCmd, func(out string) {
			d.System = parseResourcesDiag(out)
		})
	}
	if alive {
		alive = runGroup(diagNetConnCmd, func(out string) {
			netConnOut = out
			hasNetOut = true
		})
	}
	if alive {
		alive = runGroup(diagRadioUSBCmd, func(out string) {
			radioUSBOut = out
			hasNetOut = true
		})
	}

	var usbPortConn, usbContam *bool
	if hasNetOut {
		d.Network, usbPortConn, usbContam = parseNetworkDiag(netConnOut + "\n" + radioUSBOut)
	}

	if alive {
		runGroup(diagHardwareCmd, func(out string) {
			d.Hardware, failedSys, androidErrors = parseHardwareDiag(out, usbPortConn, usbContam)
		})
	} else if usbPortConn != nil || usbContam != nil {
		d.Hardware = &HardwareDiag{
			USBPortConnected: usbPortConn,
			USBContaminant:   usbContam,
		}
	}

	// Merge core installed/running facts and platform service/dropbox findings into Gateway.
	if d.Gateway == nil && (installed != nil || r.Running != nil || len(failedSys) > 0 || androidErrors != nil) {
		d.Gateway = &GatewayDiag{}
	}
	if d.Gateway != nil {
		if d.Gateway.Installed == nil && installed != nil {
			d.Gateway.Installed = installed
		}
		if r.Running != nil || len(failedSys) > 0 {
			if d.Gateway.Services == nil {
				d.Gateway.Services = &ServicesDiag{}
			}
			if r.Running != nil {
				d.Gateway.Services.RecoveryRunning = r.Running
			}
			if len(failedSys) > 0 {
				d.Gateway.Services.FailedSystemServices = failedSys
			}
		}
		if androidErrors != nil {
			d.Gateway.AndroidErrors = androidErrors
		}
	}

	effInstalled := installed
	if effInstalled == nil && d.Gateway != nil {
		effInstalled = d.Gateway.Installed
	}
	d.Recovery = buildRecovery(r, d, effInstalled)
	return d
}

func parseKV(out string, fn func(k, v string)) {
	for line := range strings.SplitSeq(out, "\n") {
		if line == "" {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok || k == "" {
			continue
		}
		fn(k, v)
	}
}

func parseBool(v string) (bool, bool) {
	switch v {
	case "true", "1", "enabled":
		return true, true
	case "false", "0", "disabled":
		return false, true
	}
	return false, false
}

func parseIntIn(v string, lo, hi int) (int, bool) {
	n, err := strconv.Atoi(v)
	if err != nil || n < lo || n > hi {
		return 0, false
	}
	return n, true
}

func parseDeci(v string, lo, hi int) (int, bool) {
	neg := false
	if strings.HasPrefix(v, "-") {
		neg = true
		v = v[1:]
	}
	wholeStr, fracStr, hasDot := strings.Cut(v, ".")
	if wholeStr == "" {
		return 0, false
	}
	whole, err := strconv.Atoi(wholeStr)
	if err != nil || whole < 0 || whole > 10000 {
		return 0, false
	}
	frac := 0
	if hasDot {
		if fracStr == "" {
			return 0, false
		}
		for i := range len(fracStr) {
			if fracStr[i] < '0' || fracStr[i] > '9' {
				return 0, false
			}
		}
		frac = int(fracStr[0] - '0')
	}
	val := whole*10 + frac
	if neg {
		val = -val
	}
	if val < lo || val > hi {
		return 0, false
	}
	return val, true
}

func parseCenti(v string, lo, hi int) (int, bool) {
	wholeStr, fracStr, ok := strings.Cut(v, ".")
	if !ok || len(fracStr) != 2 {
		return 0, false
	}
	whole, err := strconv.Atoi(wholeStr)
	if err != nil || whole < 0 || whole > 1000 {
		return 0, false
	}
	frac, err := strconv.Atoi(fracStr)
	if err != nil || frac < 0 || frac > 99 {
		return 0, false
	}
	val := whole*100 + frac
	if val < lo || val > hi {
		return 0, false
	}
	return val, true
}
