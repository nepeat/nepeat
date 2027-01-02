import Chart from 'chart.js/auto';
import { render } from './frame.js';
import { chartData } from './policy.js';

render((text, main) => {
    const { type, labels, label, values } = chartData(text);
    const canvas = document.createElement('canvas');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', label);
    main.append(canvas);
    new Chart(canvas, {
        type,
        data: { labels, datasets: [{ label, data: values }] },
        options: {
            animation: false,
            plugins: { title: { display: true, text: label }, legend: { display: type === 'pie' } }
        }
    });
});
