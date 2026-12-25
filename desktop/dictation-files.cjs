'use strict';
// The dictation files for each system: whisper.cpp's whisper-cli and the tiny.en model in one archive on Hugging Face.
// Made and uploaded by scripts/build-dictation.py (GitHub Actions: Native desktop builds, "dictation" ticked), which
// prints the entry to paste here. A system without an entry has no dictation yet.
module.exports={
  'linux-x64':{version:1,target:'linux-x64',size:31006311,unpacked:36652568,sha256:'166386e88b4dd90a588a21e4c8f9435472d0c8c62b5f8d16dd20bcaa2dc3b817',
    url:'https://huggingface.co/researchbyayan/chemez-engine/resolve/main/dictation/linux-x64/166386e88b4dd90a588a21e4c8f9435472d0c8c62b5f8d16dd20bcaa2dc3b817.tar.gz'},
  'mac-arm64':{version:1,target:'mac-arm64',size:30391416,unpacked:34666256,sha256:'ed60b03f1349bac36fddf4746398600512bdf986dd6d4072b9a2ca8de13de1e9',
    url:'https://huggingface.co/researchbyayan/chemez-engine/resolve/main/dictation/mac-arm64/ed60b03f1349bac36fddf4746398600512bdf986dd6d4072b9a2ca8de13de1e9.tar.gz'},
  'mac-x64':{version:1,target:'mac-x64',size:30611350,unpacked:35320600,sha256:'d93e5e1ba9cd4abe8390f2d815c5c2b9f0b1aeccf8a5e4771d8e67eb39240845',
    url:'https://huggingface.co/researchbyayan/chemez-engine/resolve/main/dictation/mac-x64/d93e5e1ba9cd4abe8390f2d815c5c2b9f0b1aeccf8a5e4771d8e67eb39240845.tar.gz'},
  'windows-x64':{version:1,target:'windows-x64',size:30393637,unpacked:34742162,sha256:'0e5bc93b437380312b10f43d16d0c463c6f91597d799f42d233cb814ef72daec',
    url:'https://huggingface.co/researchbyayan/chemez-engine/resolve/main/dictation/windows-x64/0e5bc93b437380312b10f43d16d0c463c6f91597d799f42d233cb814ef72daec.tar.gz'},
};
