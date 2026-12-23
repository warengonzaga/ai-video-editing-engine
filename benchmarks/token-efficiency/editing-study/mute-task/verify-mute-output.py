#!/usr/bin/env python3
"""Verify a muted synthetic A1 export without model interpretation."""
import json, math, re, subprocess, sys
from array import array
from pathlib import Path
if len(sys.argv) != 3: raise SystemExit('usage: verify-mute-output.py SOURCE.mp4 RENDER.mp4')
source, render = map(Path, sys.argv[1:])
def run(args): return subprocess.run([str(x) for x in args], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
def probe(path): return json.loads(run(['/usr/bin/ffprobe','-v','error','-count_frames','-show_entries','format=duration:stream=codec_type,width,height,avg_frame_rate,nb_read_frames,sample_rate,start_time,duration','-of','json',path]).stdout)
def audio_pcm(path):
    return run(['/usr/bin/ffmpeg','-v','error','-i',path,'-map','0:a:0','-ac','1','-ar','48000','-f','s16le','-']).stdout
errors=[]; src=probe(source); out=probe(render)
sv=next((x for x in src['streams'] if x['codec_type']=='video'),None); v=next((x for x in out['streams'] if x['codec_type']=='video'),None); a=next((x for x in out['streams'] if x['codec_type']=='audio'),None)
if not sv or not v: errors.append('missing-video')
if v:
    if v.get('width')!=1080 or v.get('height')!=1920 or v.get('avg_frame_rate')!='30/1': errors.append('video-format')
    if int(v.get('nb_read_frames',0))!=240: errors.append('frame-count')
if abs(float(out['format']['duration'])-8.0)>0.001: errors.append('duration')
ssim=None
try:
    res=run(['/usr/bin/ffmpeg','-hide_banner','-nostats','-i',source,'-i',render,'-filter_complex','[0:v]trim=duration=8,setpts=PTS-STARTPTS,format=yuv420p[v0];[1:v]trim=duration=8,setpts=PTS-STARTPTS,format=yuv420p[v1];[v0][v1]ssim','-f','null','-'])
    m=re.search(rb'SSIM Y:([0-9.]+).*?U:([0-9.]+).*?V:([0-9.]+).*?All:([0-9.]+)',res.stderr)
    if m: ssim={k:float(x) for k,x in zip(('Y','U','V','All'),m.groups())}
except Exception: pass
if not ssim: errors.append('ssim-unavailable')
elif ssim['All']<0.98: errors.append('video-content-similarity')
audio=None
if a:
    pcm=audio_pcm(render)
    samples=array('h'); samples.frombytes(pcm)
    rms=math.sqrt(sum(x*x for x in samples)/max(1,len(samples)))/32768
    dbfs=20*math.log10(max(rms,1e-12))
    audio={'sampleRate':int(a.get('sample_rate',0)),'durationSeconds':float(a.get('duration',0)),'rmsDbfs':round(dbfs,2),'sampleCount':len(samples)}
    if audio['sampleRate']!=48000: errors.append('audio-sample-rate')
    if abs(audio['durationSeconds']-8.0)>0.04: errors.append('audio-duration')
    if dbfs>-60: errors.append('audio-not-muted')
print(json.dumps({'passed':not errors,'errors':errors,'targetSeconds':8,'expectedFrames':240,'actualDurationSeconds':float(out['format']['duration']),'actualVideoFrames':int(v.get('nb_read_frames',0)) if v else None,'ssimAgainstSource':ssim,'audio':audio,'scope':'duration/frame/video-preservation and silence QA; does not score artistic quality or speech intelligibility'},indent=2))
