const validPoint = point => Number.isFinite(point?.latitude) && Math.abs(point.latitude) <= 90 &&
  Number.isFinite(point?.longitude) && Math.abs(point.longitude) <= 180;

async function drivingRoute(req, res) {
  const { origin, destination } = req.body || {};
  if (![origin, destination].every(validPoint)) {
    return res.status(400).json({ success: false, message: 'Vị trí đi và đến phải hợp lệ.' });
  }
  const points = [origin, destination].map(point => `${point.longitude},${point.latitude}`).join(';');
  const base = (process.env.EV_ROUTING_URL || 'https://routing.openstreetmap.de/routed-car').replace(/\/+$/, '');
  try {
    const response = await fetch(`${base}/route/v1/driving/${points}?overview=simplified&geometries=geojson`, {
      signal: AbortSignal.timeout(7000),
    });
    if (!response.ok) throw new Error('Routing provider unavailable');
    const result = await response.json();
    const route = result.routes?.[0];
    if (result.code !== 'Ok' || !route) {
      return res.status(404).json({ success: false, message: 'Chưa tìm thấy đường ô tô tới trạm từ vị trí này.' });
    }
    const coordinates = route.geometry?.coordinates?.map(([longitude, latitude]) => ({ latitude, longitude }));
    if (!coordinates || coordinates.length < 2 || !coordinates.every(validPoint) ||
        !Number.isFinite(route.distance) || !Number.isFinite(route.duration)) throw new Error('Invalid route');
    return res.set('Cache-Control', 'no-store').json({
      success: true, data: { coordinates, distanceM: route.distance, durationSec: route.duration },
    });
  } catch {
    return res.status(503).json({ success: false, message: 'Dịch vụ chỉ đường chưa phản hồi. Hãy thử lại.' });
  }
}

module.exports = { drivingRoute };
