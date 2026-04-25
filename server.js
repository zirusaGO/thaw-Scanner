const express = require('express');
const puppeteer = require('puppeteer');
const cors = require('cors');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json());

let browser = null;

// Initialize browser
async function initBrowser() {
  if (!browser) {
    browser = await puppeteer.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });
  }
  return browser;
}

// Search product endpoint
app.post('/api/search-product', async (req, res) => {
  const { username, password, upc } = req.body;

  if (!username || !password || !upc) {
    return res.status(400).json({ error: 'Missing username, password, or UPC' });
  }

  let page = null;
  try {
    const browser = await initBrowser();
    page = await browser.newPage();
    
    // Set timeout
    page.setDefaultTimeout(30000);
    page.setDefaultNavigationTimeout(30000);

    // Navigate to portal
    console.log('Navigating to portal...');
    await page.goto('https://storeportal.cfgodigital.com/', {
      waitUntil: 'networkidle2'
    });

    // Try to login
    console.log('Attempting login...');
    try {
      // Look for login form
      const loginInput = await page.$('input[type="text"]');
      if (loginInput) {
        await loginInput.type(username);
        
        // Click next button
        await Promise.all([
          page.click('button:contains("Next"), button[type="submit"]'),
          page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 10000 }).catch(() => {})
        ]);
        
        // Wait for password field
        await page.waitForSelector('input[type="password"], input[placeholder*="password"]', { timeout: 5000 }).catch(() => {});
        
        const passwordInput = await page.$('input[type="password"]');
        if (passwordInput) {
          await passwordInput.type(password);
          
          // Click verify button
          await Promise.all([
            page.click('button:contains("Verify"), button[type="submit"]'),
            page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 10000 }).catch(() => {})
          ]);
        }
      }
    } catch (loginError) {
      console.log('Login attempt completed (may already be logged in):', loginError.message);
    }

    // Wait for dashboard to load
    await page.waitForTimeout(2000);

    // Search for product
    console.log('Searching for UPC:', upc);
    const trimmedUPC = upc.substring(1); // Remove first digit
    
    // Find search box and search
    const searchBox = await page.$('input[placeholder*="Search"], input[type="search"]');
    if (searchBox) {
      await searchBox.click({ count: 3 });
      await page.keyboard.press('Backspace');
      await searchBox.type(trimmedUPC);
      await page.keyboard.press('Enter');
      
      // Wait for results
      await page.waitForTimeout(3000);
    }

    // Extract product link
    console.log('Extracting product data...');
    const productLink = await page.evaluate(() => {
      // Look for product links
      const links = Array.from(document.querySelectorAll('a[href*="/product/"]'));
      if (links.length > 0) {
        return {
          text: links[0].textContent.trim(),
          href: links[0].getAttribute('href')
        };
      }
      return null;
    });

    if (!productLink) {
      await page.close();
      return res.status(404).json({ error: 'Product not found' });
    }

    // Navigate to product details
    console.log('Getting product details:', productLink.href);
    await page.goto(`https://storeportal.cfgodigital.com${productLink.href}`, {
      waitUntil: 'networkidle2'
    });

    // Extract detailed product information
    const details = await page.evaluate(() => {
      // Get product name
      const nameEl = document.querySelector('h1, h2, [class*="title"], [class*="name"]');
      const name = nameEl ? nameEl.textContent.trim() : '';

      // Get price
      const priceEl = Array.from(document.querySelectorAll('*')).find(el => 
        el.textContent.includes('$') && el.textContent.length < 20
      );
      const price = priceEl ? priceEl.textContent.trim() : '0.00';

      // Get all text content and search for thaw days
      const bodyText = document.body.textContent;
      let thawDays = 0;
      let comments = '';

      // Look for "COMMENTS:" section
      const commentsMatch = bodyText.match(/COMMENTS:?\s*(.+?)(?=\n|$)/i);
      if (commentsMatch) {
        comments = commentsMatch[1].trim();
        const daysMatch = comments.match(/(\d+)\s*[-\s]?days?/i);
        if (daysMatch) {
          thawDays = parseInt(daysMatch[1]);
        }
      }

      // Also look for shelf life patterns
      if (thawDays === 0) {
        const shelfMatch = bodyText.match(/shelf\s*life[:\s]+(\d+)\s*days?/i);
        if (shelfMatch) {
          thawDays = parseInt(shelfMatch[1]);
        }
      }

      return {
        name: name || 'Product',
        price: price,
        comments: comments,
        thawDays: thawDays,
        fullText: bodyText.substring(0, 500) // For debugging
      };
    });

    console.log('Product details extracted:', details);
    await page.close();

    res.json({
      success: true,
      product: {
        name: details.name,
        price: details.price,
        thawDays: details.thawDays,
        comments: details.comments
      }
    });

  } catch (error) {
    console.error('Search error:', error);
    if (page) await page.close();
    res.status(500).json({ error: 'Search failed: ' + error.message });
  }
});

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

// Start server
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

// Cleanup on exit
process.on('SIGINT', async () => {
  if (browser) {
    await browser.close();
  }
  process.exit();
});
