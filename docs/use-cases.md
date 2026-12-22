# ใช้ Context Compactor กับ coding agent

ตัวอย่างทั้งหมดรันใน Bash หรือ zsh จากโฟลเดอร์ที่มี `cli.mjs` ตามลำดับใน shell เดียวกัน ใช้ฐานข้อมูลชั่วคราวแยกจากงานจริง

```sh
tool="$PWD"
export CONTEXT_COMPACTOR_DIR="$(mktemp -d)"
source_id() {
  node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).source'
}
```

## 1. หาสาเหตุที่ test ล้มโดยไม่ส่ง log ทั้งก้อนให้ agent

คำสั่งจำลองเขียนข้อมูลทั่วไปลง stdout และข้อผิดพลาดลง stderr จากนั้นจบด้วยรหัส 17 ให้ agent ตรวจสถานะและค้นข้อมูลเพิ่มจาก source เดิม

```sh
status=0
result=$("$tool/capture.sh" timeout node -e '
  console.log("ok\n".repeat(10000))
  console.log("retry limit 3")
  console.error("ERROR timeout")
  process.exitCode = 17
') || status=$?
printf '%s\n' "$result"
test "$status" -eq 17
id=$(printf '%s' "$result" | source_id)
node "$tool/cli.mjs" search "$id" --query retry --json --bytes 256
```

ควรเห็น `producer=17 compact=0` และ `ERROR timeout` จากนั้นค้นพบ `retry limit 3` โดยไม่ต้องรัน test ซ้ำ ข้อมูลนี้บอกว่าเกิด timeout แต่ยังสรุปสาเหตุไม่ได้

## 2. ค้น log ภาษาไทยจากอีกโฟลเดอร์ แล้วตรวจต้นฉบับ

```sh
log="$CONTEXT_COMPACTOR_DIR/example.log"
printf 'เริ่มงาน\r\nข้อมูล ถูกต้อง\r\nจบ' > "$log"
saved=$(node "$tool/cli.mjs" compact --json < "$log")
id=$(printf '%s' "$saved" | source_id)
(
  cd "$CONTEXT_COMPACTOR_DIR" || exit 1
  node "$tool/cli.mjs" search "$id" --query ข้อมูล --json --bytes 256
  node "$tool/cli.mjs" show "$id" | cmp - "$log"
)
```

ผลค้นควรมี `ข้อมูล ถูกต้อง` และ `cmp` คืน 0 โดยไม่พิมพ์ log เต็ม หากเปิด shell ใหม่ให้กำหนด path ของเครื่องมือและ store เดิมอีกครั้ง

## 3. แยกกรณีค้นไม่เจอกับคำสั่งที่ไม่มี output

```sh
node "$tool/cli.mjs" search "$id" --query missing --json
"$tool/capture.sh" error true
```

กรณีแรกได้ `matched=false` และยังมี source ให้ค้นต่อ กรณีหลังได้ `source=null` และสถานะ 0 ทั้งคู่ ข้อมูลตัวอย่างจะอยู่ในโฟลเดอร์ชั่วคราวจนกว่าจะลบ

## ตัวอย่างคำสั่งที่ส่งให้ agent

> ใช้ capture.sh เก็บผล node --test ค้นคำว่า fail และ error ตรวจ exit code และอ่านหลักฐานเพิ่มจาก source เดิมถ้าจำเป็น สรุปชื่อ test ที่ล้มพร้อมข้อความที่พบ ห้ามส่ง log เต็มกลับมา

## 4. ให้ agent เลือกขนาด output และกลับมาทำงานต่อ

ใช้ store เดิมจากขั้นแรก ตั้งชื่อ session ให้ตรงกันทั้ง shell และ MCP ตัวอย่างนี้ใช้ `npm ci` ติดตั้ง dependencies ก่อนใช้งาน token budget

```sh
export CONTEXT_COMPACTOR_SESSION=build_1
"$tool/capture.sh" --auto error printf 'ok\n'
saved=$("$tool/capture.sh" --auto timeout node -e 'console.log("ok\n".repeat(5000) + "timeout job42")')
id=$(printf '%s' "$saved" | source_id)
node "$tool/cli.mjs" checkpoint "ตรวจ retry ของ job42 จาก source $id"
node "$tool/cli.mjs" resume
node "$tool/cli.mjs" search "$id" --query job42 --tokens 128 --json
```

คำสั่งแรกคืน `ok` โดยไม่บันทึก คำสั่งถัดไปเก็บ log ยาวไว้ใน session และคืนเฉพาะผลค้น ถ้าส่ง log เดิมซ้ำจะได้ ID เดิม เมื่อเปิด agent ใหม่ให้เรียก MCP `resume` ด้วย session เดิม แล้วใช้ `search` ตาม ID ที่คืนมา หากอยากเก็บ output สั้นไว้ค้นภายหลัง ให้เอา `--auto` ออก

## 5. ตรวจ security log รายวัน

ดู [Blue Team demo](blue-team.md) สำหรับข้อมูลจำลอง 3 วัน วิธีวัด token และเคสที่การค้นเฉพาะ severity พลาด
