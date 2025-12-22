import axios from "axios";

const apiClient = axios.create({
  baseURL: "http://localhost:5001",
  withCredentials: false,
});

export default apiClient;
