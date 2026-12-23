export function evaluateRenderProbe(probe, targetSeconds) {
  const errors = [];
  const video = probe?.streams?.find((stream) => stream.codec_type === 'video');
  const audio = probe?.streams?.find((stream) => stream.codec_type === 'audio');
  const expectedFrames = targetSeconds * 30;
  if (!video) errors.push('missing-video');
  else {
    if (video.width !== 1080 || video.height !== 1920) errors.push('video-dimensions');
    if (video.r_frame_rate !== '30/1') errors.push('video-frame-rate');
    if (Number(video.nb_read_frames) !== expectedFrames) errors.push('video-frame-count');
  }
  if (!audio) errors.push('missing-audio');
  else if (Number(audio.sample_rate) !== 48000) errors.push('audio-sample-rate');
  if (!Number.isFinite(probe?.durationSeconds) || Math.abs(probe.durationSeconds - targetSeconds) > 1 / 30 + 0.001) errors.push('container-duration');
  if (audio?.duration && Math.abs(Number(audio.duration) - targetSeconds) > 1 / 30 + 0.02) errors.push('audio-duration');
  return { passed: errors.length === 0, targetSeconds, expectedFrames, errors };
}
