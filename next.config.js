/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Webhook bodies can be moderately large in batches; raise default body parser limit at route level
};

module.exports = nextConfig;
