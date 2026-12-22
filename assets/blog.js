const filters = document.querySelector('.filters');
const posts = [...document.querySelectorAll('.post-card')];
const status = document.getElementById('filter-status');

if (filters && status) {
  const buttons = [...filters.querySelectorAll('button[data-filter]')];
  filters.addEventListener('click', (event) => {
    const selected = event.target.closest('button[data-filter]');
    if (!selected) return;
    const category = selected.dataset.filter;

    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(button === selected));
    }

    let visible = 0;
    for (const post of posts) {
      post.hidden = category !== 'all' && post.dataset.category !== category;
      if (!post.hidden) visible += 1;
    }
    status.textContent = `「${selected.textContent.trim()}」显示 ${visible} 篇文章`;
  });
  filters.hidden = false;
}
