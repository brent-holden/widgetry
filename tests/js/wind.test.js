import {windModel} from '../../gnome-extension/lib/render.js';
import {assertEqual, describe, it} from './harness.js';

describe('wind model', () => {
    it('shows current speed, direction, gusts and hourly rows', () => {
        const widget = {options: {
            location: 'Oslo', latitude: 59.91, longitude: 10.75,
            units: 'celsius', show_hourly: true, hours: 3,
        }};
        const weather = {
            units: 'celsius',
            wind: 12.4,
            wind_direction: 315,
            wind_gusts: 20,
            wind_hourly: [
                {time: '2026-12-24T12:00', speed: 12, direction: 315},
                {time: '2026-12-24T13:00', speed: 14, direction: 320},
                {time: '2026-12-24T14:00', speed: 16, direction: 330},
                {time: '2026-12-24T15:00', speed: 18, direction: 340},
            ],
        };
        const model = windModel(widget, weather, new Date(2026, 11, 24, 12, 30));
        assertEqual(model.headline, '12 km/h');
        assertEqual(model.headlineDetail, 'From NW (315°) · Gusts 20 km/h');
        assertEqual(model.compass, 315);
        assertEqual(model.link, 'https://www.windy.com/?59.910,10.750,8');
        assertEqual(model.rows.map(row => row.label), ['Peak, next 24 h', '12 PM', '1 PM', '2 PM']);
        assertEqual([model.rows[0].value, model.rows[0].detail], ['18 km/h', '3 PM · from NNW']);
        assertEqual([model.rows[1].detail, model.rows[1].arrow], ['NW', 315]);
    });
});